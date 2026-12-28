/**
 * "Niet meer bij deze klant": what the office agreed about one chef at one client counts on every
 * road that puts a chef on a shift. The office reads what was agreed, when and by whom; the chef
 * reads a neutral sentence; the client reads nothing.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { eq } from "drizzle-orm";

import { matchesForShiftAction } from "@/app/(admin)/admin/business/roster/planbord/actions";
import ShiftDetailPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import ChefOpenPage from "@/app/(chef)/chef/open/page";
import ClientShiftHubPage from "@/app/(client)/client/shifts/[shiftId]/page";
import { POST as pressShortlist } from "@/app/api/ai/shortlist/propose/route";
import { OpenShiftDrawer } from "@/components/dashboard/drawer/OpenShiftDrawer";
import { matchChefsToRequirement, suggestChefsForShift } from "@/lib/ai/read-model/staffing";
import { db } from "@/lib/db/client";
import {
  aiFacts,
  auditLog,
  chefDocuments,
  clients,
  matchIntel,
  notifications,
  placements,
  shiftInterests,
  shifts,
  users,
  type AiFact,
} from "@/lib/db/schema";
import { getChefClientHistory } from "@/lib/domain/chef-history";
import { answerOffer } from "@/lib/domain/chef-response";
import { saveFact, withdrawFact, type By } from "@/lib/domain/facts";
import { getMatchIntel, getProvenMatchOpportunities } from "@/lib/domain/intel";
import {
  draftPlacement,
  factsAdjust,
  findMatchesForShift,
  getMatchReasonsForPlacement,
  proposePlacement,
  rankChefsForShift,
} from "@/lib/domain/matching";
import { checkPlacements } from "@/lib/domain/placement-guard";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { autofillWeek, copyLastWeek } from "@/lib/domain/roster-autofill";
import { confirmAcceptedForPeriod, publishDraftsForPeriod } from "@/lib/domain/roster-publish";
import { claimEmergencyShift, expressInterest } from "@/lib/domain/shift-interests";
import { env } from "@/lib/env";
import { nl } from "@/lib/i18n/dictionaries/nl";
import { passedOverText } from "@/lib/publish-skip-label";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { login, mails } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";
import { actor, ask } from "./_tools";

useDatabase();

/** A reader without a single right. */
const NOBODY = { userId: "", rights: new Set<string>() };

const HOUR = 3600_000;
const START = new Date("2099-07-01T08:00:00Z"); // Wednesday, 10:00 in Amsterdam
const at = (h: number) => new Date(START.getTime() + h * HOUR);
const PERIOD = { startUtc: at(-10), endUtc: at(14) }; // that Dutch day
const REASON = "Klant en chef hebben het uitgepraat";

const flags = env as Record<string, unknown>;
const ON = ["CHEF_OPEN_SHIFTS_ENABLED", "EMERGENCY_CLAIM_ENABLED", "AI_SHORTLIST_ACTIONS_ENABLED"];
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2099-06-29T10:00:00Z") });
  for (const name of ON) flags[name] = "true";
});
afterEach(() => {
  mock.timers.reset();
  for (const name of [...ON, "MATCHING_FAVORITES_ENABLED"]) delete flags[name];
});

/** Somebody at the office who may plan. */
const planner = async (name: string | null = "Anna Planner"): Promise<By> => ({
  userId: (await makeUser({ name })).id,
  rights: new Set(ROLE_GRANTS.owner),
});
type Pair = { chefId: string; clientId: string };
async function agree(pair: Pair, effect: NonNullable<AiFact["effect"]>, more: { until?: string; by?: By } = {}) {
  const by = more.by ?? (await planner());
  const saved = await saveFact({ ...pair, effect, until: more.until, text: "Ging twee keer mis in de avonddienst" }, by);
  assert.ok(saved.ok);
  return { id: saved.id, by };
}
const sousChef = (fullName: string, more: Parameters<typeof makeChef>[0] = {}) => makeChef({ fullName, vakniveau: "sous_chef", ...more });

const AGREED = /kantoor: niet meer bij deze klant \(afgesproken door Anna Planner op 29 juni 2099\)/;

/* ----- every road ------------------------------------------------------------------ */

type Roads = Record<string, () => Promise<unknown>>;

/** A chef with everything in order, who worked at this client last week and is wanted back, and an urgent shift there. */
async function everything() {
  const office = await actor();
  const officeLogin = login.session;
  const { user, chef } = await chefLogin({
    fullName: "Chef Weg", vakniveau: "sous_chef", availableForEmergency: true, firstName: "Chef", surname: "Weg",
    dateOfBirth: "1990-01-01", street: "Straat", houseNumber: "1", postcode: "1000AA", bsnEncrypted: "x", ibanEncrypted: "x",
    bankAccountHolderName: "Chef", idType: "passport", idNumberEncrypted: "x", idExpiresAt: "2099-12-31", applyingAs: "chef",
    employmentType: "payroll",
  });
  const chefSession = login.session;
  for (const type of ["id_copy_front", "id_copy_back"] as const) {
    await db.insert(chefDocuments).values({ chefId: chef.id, type, filename: "id.pdf", r2Key: `${chef.id}/${type}` });
  }
  const client = await makeClient({ companyName: "Hotel Hier" });
  const shift = await makeShift({ clientId: client.id, startsAt: START, isEmergency: true });
  const lastWeek = await makeShift({ clientId: client.id, startsAt: at(-7 * 24), status: "completed" });
  await makePlacement({ shiftId: lastWeek.id, chefId: chef.id, status: "completed" });
  await db.insert(matchIntel).values({ chefId: chef.id, clientId: client.id, wouldRehire: true });

  /** Do it as this person, and start again without a placement on the shift. */
  const alone = async <T,>(session: unknown, road: () => Promise<T>): Promise<T> => {
    login.session = session;
    const result = await road();
    await db.delete(placements).where(eq(placements.shiftId, shift.id));
    await db.delete(shiftInterests);
    await db.update(shifts).set({ status: "open" }).where(eq(shifts.id, shift.id));
    return result;
  };
  const actorUserId = office.actor.requestedByUserId;
  const by = { proposedBy: actorUserId };
  const stands = (status: "draft" | "proposed" | "accepted") => makePlacement({ shiftId: shift.id, chefId: chef.id, status });

  /** What the office can do with this chef, road by road. */
  const officeRoads: Roads = {
    propose: async () => (await proposePlacement(shift.id, chef.id, by)).status,
    "propose, with a reason": async () =>
      (await proposePlacement(shift.id, chef.id, { ...by, override: { overriddenBy: actorUserId, reason: REASON } })).status,
    "propose, by the assistant": async () =>
      // A reason it makes up itself goes nowhere.
      (await ask<{ status: string }>("placements.propose", { shiftId: shift.id, chefId: chef.id, overrideReason: REASON }, office)).data.status,
    "propose, next to the answer of the assistant": async () => {
      const body = JSON.stringify({ shiftId: shift.id, chefId: chef.id });
      const answer = await pressShortlist(new Request("https://app.test.invalid/api", { method: "POST", body }));
      return ((await answer.json()) as { ok: boolean }).ok ? "proposed" : "blocked";
    },
    "concept, by hand": async () => (await draftPlacement(shift.id, chef.id, by)).status,
    "concept, picked by a program": async () => {
      const res = await autofillWeek({ ...PERIOD, actorUserId });
      return `${res.filled}${passedOverText(res.passedOver)}`;
    },
    "concept, copied from last week": async () => {
      const res = await copyLastWeek({ ...PERIOD, actorUserId });
      return `${res.filled}${passedOverText(res.passedOver)}`;
    },
    publish: async () => {
      await stands("draft");
      const res = await publishDraftsForPeriod({ ...PERIOD, actorUserId });
      return res.skipped[0]?.reason ?? `${res.published}`;
    },
    confirm: async () => {
      const { id } = await stands("accepted");
      const res = await transitionPlacement({ placementId: id, newStatus: "confirmed", actorUserId });
      return res.ok ? "confirmed" : res.reason;
    },
    "confirm, with a reason": async () => {
      const { id } = await stands("accepted");
      const override = { overriddenBy: actorUserId, reason: REASON };
      const res = await transitionPlacement({ placementId: id, newStatus: "confirmed", actorUserId, override });
      return res.ok ? "confirmed" : res.reason;
    },
    "confirm, by the assistant": async () => {
      const { id } = await stands("accepted");
      const { data } = await ask<{ changed?: boolean }>("placements.confirm", { placementId: id }, office);
      return data.changed ? "confirmed" : "blocked";
    },
    "confirm the whole week": async () => {
      await stands("accepted");
      return `${(await confirmAcceptedForPeriod({ ...PERIOD, actorUserId })).confirmed}`;
    },
    "the list for the shift": async () =>
      (await rankChefsForShift(shift.id)).matches.map((m) => [m.score, m.reasons, m.findings.map((f) => f.kind)]),
    "the drawer of the shift": async () => words(await show(await OpenShiftDrawer({ shiftId: shift.id }), "/admin/business")),
    "the advice of the assistant": async () => (await suggestChefsForShift(shift.id, 5, NOBODY))!.matches.map((m) => [m.score, m.reasons, m.warnings]),
    "a search without a shift": async () => {
      const found = await matchChefsToRequirement({ roleNeeded: "sous_chef", clientId: client.id, date: "2099-07-01" });
      return [found.matches.map((m) => [m.score, m.reasons, m.warnings]), found.nearMisses.map((m) => m.blockedBy)];
    },
    "tips for open shifts": async () => (await getProvenMatchOpportunities()).length,
  };
  /** What the chef can do. */
  const chefRoads: Roads = {
    board: async () => (words(await show(await ChefOpenPage({ searchParams: Promise.resolve({}) }))).includes("Hotel Hier") ? "shown" : "hidden"),
    interest: async () => {
      const res = await expressInterest({ chefId: chef.id, shiftId: shift.id });
      return res.ok ? "ok" : res.reason;
    },
    claim: async () => {
      const res = await claimEmergencyShift({ chefId: chef.id, shiftId: shift.id });
      return res.ok ? "ok" : res.reason;
    },
    // The offer was ours: the chef may say yes, and the office reads it when it confirms.
    "yes to an offer": async () => {
      const offer = await stands("proposed");
      const res = await answerOffer({ chefUserId: user.id, placementId: offer.id, answer: "accepted" });
      return res.ok ? "ok" : res.error;
    },
  };
  const walk = async () => {
    const got: Record<string, unknown> = {};
    for (const [road, go] of Object.entries(officeRoads)) got[road] = await alone(officeLogin, go);
    for (const [road, go] of Object.entries(chefRoads)) got[road] = await alone(chefSession, go);
    return got;
  };
  return { chef, client, shift, walk };
}

test("every road that puts a chef on a shift obeys the rule, and without it nothing is different", async () => {
  const { chef, client, walk } = await everything();
  const lists = ["the list for the shift", "the drawer of the shift", "the advice of the assistant", "a search without a shift"];
  const roadsOf = (got: Record<string, unknown>) => Object.fromEntries(Object.entries(got).filter(([road]) => !lists.includes(road)));

  const before = await walk();
  assert.deepEqual(roadsOf(before), {
    propose: "proposed",
    "propose, with a reason": "proposed",
    "propose, by the assistant": "proposed",
    "propose, next to the answer of the assistant": "proposed",
    "concept, by hand": "draft",
    "concept, picked by a program": "1",
    "concept, copied from last week": "1",
    publish: "1",
    confirm: "confirmed",
    "confirm, with a reason": "confirmed",
    "confirm, by the assistant": "confirmed",
    "confirm the whole week": "1",
    "tips for open shifts": 1,
    board: "shown",
    interest: "ok",
    claim: "ok",
    "yes to an offer": "ok",
  });
  assert.doesNotMatch(JSON.stringify(before), /kantoor: |afspraak van kantoor/);

  const { id, by } = await agree({ chefId: chef.id, clientId: client.id }, "block");
  const during = await walk();
  const LEFT_OUT = "0 1 chef overgeslagen: niet meer bij die klant (afspraak van kantoor).";
  assert.deepEqual(roadsOf(during), {
    propose: "blocked",
    "propose, with a reason": "proposed",
    "propose, by the assistant": "blocked",
    "propose, next to the answer of the assistant": "blocked",
    "concept, by hand": "draft",
    "concept, picked by a program": LEFT_OUT,
    "concept, copied from last week": LEFT_OUT,
    publish: "office_rule",
    confirm: "blocked",
    "confirm, with a reason": "confirmed",
    "confirm, by the assistant": "blocked",
    "confirm the whole week": "0",
    "tips for open shifts": 0,
    board: "hidden",
    interest: "klant_blocked",
    claim: "klant_blocked",
    "yes to an offer": "ok",
  });
  const [[score, reasons]] = before["the list for the shift"] as [[number, string[]]];
  assert.deepEqual(during["the list for the shift"], [[score, reasons, ["office_rule"]]], "still in the list, with the same score");
  assert.match(during["the drawer of the shift"] as string, AGREED);
  assert.match(JSON.stringify(during["the advice of the assistant"]), /Staat in de weg: kantoor: niet meer bij deze klant/);
  const [fits, nearMisses] = during["a search without a shift"] as [unknown[], string[]];
  assert.deepEqual(fits, []);
  assert.match(nearMisses.join(), AGREED);

  assert.ok((await withdrawFact({ id }, by)).ok);
  assert.deepEqual(await walk(), before);
});

/* ----- what everybody reads --------------------------------------------------------- */

test("the office reads who agreed it and when; the log of the exception says why, and names nobody", async () => {
  const [chef, client, office] = [await sousChef("Chef Weg"), await makeClient(), await makeUser()];
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  await agree({ chefId: chef.id, clientId: client.id }, "block");
  const by = { proposedBy: office.id };

  const refused = await proposePlacement(shift.id, chef.id, by);
  assert.ok(refused.status === "blocked");
  assert.match(refused.blockers.join(), new RegExp(`^${AGREED.source}$`));
  const short = await proposePlacement(shift.id, chef.id, { ...by, override: { overriddenBy: office.id, reason: "toch maar" } });
  assert.equal(short.status, "blocked", "a reason of a word or two is none");
  const { status } = await proposePlacement(shift.id, chef.id, { ...by, override: { overriddenBy: office.id, reason: REASON } });
  assert.equal(status, "proposed");
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "placements.compliance_override"));
  assert.equal(line!.userId, office.id);
  assert.deepEqual(line!.after, {
    reason: REASON,
    blockers: ["kantoor: niet meer bij deze klant (afgesproken op 29 juni 2099)"],
    phase: "propose",
  });
});

test("a rule of a colleague without a name still says when it was agreed", async () => {
  const [chef, client] = [await sousChef("Chef Weg"), await makeClient()];
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  const { id, by } = await agree({ chefId: chef.id, clientId: client.id }, "block", { by: await planner(null) });
  const says = async () => (await suggestChefsForShift(shift.id, 5, NOBODY))!.matches[0]!.warnings[0];
  const WHEN = "Staat in de weg: kantoor: niet meer bij deze klant (afgesproken op 29 juni 2099)";
  assert.equal(await says(), WHEN);
  // The account is gone.
  await db.delete(users).where(eq(users.id, by.userId));
  assert.equal((await db.select().from(aiFacts).where(eq(aiFacts.id, id)))[0]!.decidedBy, null);
  assert.equal(await says(), WHEN);
});

test("the chef reads the neutral sentence, and the client reads nothing", async () => {
  const { user, chef } = await chefLogin({ fullName: "Chef Weg", vakniveau: "sous_chef" });
  const chefSession = login.session;
  const clientUser = await signIn({ role: "client_user", grants: [], user: { kind: "client" } });
  const clientSession = login.session;
  const client = await makeClient({ userId: clientUser.id, onboardingStatus: "submitted" });
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  const office = await makeUser();
  await agree({ chefId: chef.id, clientId: client.id }, "block");
  const INTERNAL = /kantoor: (niet|liever|graag)|afgesproken (door|op \d)|afspraak van kantoor|Anna Planner|avonddienst|niet meer bij/i;

  login.session = chefSession;
  const refusal = await expressInterest({ chefId: chef.id, shiftId: shift.id });
  assert.ok(!refusal.ok);
  const board = words(await show(await ChefOpenPage({ searchParams: Promise.resolve({ claim: refusal.reason }) })));
  assert.ok(board.includes(nl.shifts.claim.klant_blocked));
  assert.doesNotMatch(board, INTERNAL);

  // The office goes on anyway, up to and including the confirmation.
  const override = { overriddenBy: office.id, reason: REASON };
  const offer = await proposePlacement(shift.id, chef.id, { proposedBy: office.id, override });
  assert.ok(offer.status === "proposed");
  assert.ok((await answerOffer({ chefUserId: user.id, placementId: offer.placementId, answer: "accepted" })).ok);
  const confirmed = await transitionPlacement({ placementId: offer.placementId, newStatus: "confirmed", actorUserId: office.id, override });
  assert.ok(confirmed.ok);

  login.session = clientSession;
  const hub = await ClientShiftHubPage({ params: Promise.resolve({ shiftId: shift.id }), searchParams: Promise.resolve({}) });
  const text = words(await show(hub, "/client"));
  assert.ok(text.includes("Chef Weg"));
  const reasons = await getMatchReasonsForPlacement(offer.placementId);
  assert.ok(reasons.length > 0);
  const bells = (await db.select().from(notifications)).filter((n) => [user.id, clientUser.id].includes(n.userId));
  const sent = mails.filter((m) => m.to.some((to) => [chef.email, client.email].includes(to)));
  assert.ok(bells.length > 0 && sent.length > 0);
  for (const read of [text, reasons.join(), ...bells.map((b) => `${b.title} ${b.body}`), ...sent.map((m) => `${m.subject} ${words(m.html)}`)]) {
    assert.doesNotMatch(read, INTERNAL);
    assert.ok(!read.includes(REASON));
  }
});

test("a rule made after the offer: the chef says yes, and the week is confirmed without him", async () => {
  const { user, chef } = await chefLogin({ fullName: "Chef Weg", vakniveau: "sous_chef" });
  const office = await makeUser();
  const [client, sister] = [await makeClient(), await makeClient()];
  const offers = [];
  for (const [i, clientId] of [client.id, sister.id].entries()) {
    const shift = await makeShift({ clientId, startsAt: at(i * 24) });
    const offer = await proposePlacement(shift.id, chef.id, { proposedBy: office.id });
    assert.ok(offer.status === "proposed");
    offers.push(offer.placementId);
  }
  await agree({ chefId: chef.id, clientId: client.id }, "block");
  for (const placementId of offers) {
    assert.deepEqual(await answerOffer({ chefUserId: user.id, placementId, answer: "accepted" }), { ok: true });
  }
  const res = await confirmAcceptedForPeriod({ startUtc: at(-10), endUtc: at(48), actorUserId: office.id });
  assert.equal(res.confirmed, 1, "the other client is another agreement");
  assert.deepEqual(res.skipped.map((s) => [s.placementId, s.chefName]), [[offers[0], "Chef Weg"]]);
  assert.match(res.skipped[0]!.label, AGREED);
});

test("publishing a week leaves one chef behind, and says who agreed that", async () => {
  const [client, office] = [await makeClient(), await makeUser()];
  const team = [];
  for (const name of ["Chef A", "Chef Weg", "Chef Z"]) {
    const chef = await sousChef(name);
    const shift = await makeShift({ clientId: client.id, startsAt: START });
    await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "draft" });
    team.push(chef);
  }
  await agree({ chefId: team[1]!.id, clientId: client.id }, "block");
  await agree({ chefId: team[2]!.id, clientId: client.id }, "penalty");
  const res = await publishDraftsForPeriod({ ...PERIOD, actorUserId: office.id });
  assert.deepEqual([res.published, res.total], [2, 3]);
  assert.deepEqual(res.skipped.map((s) => [s.chefName, s.reason]), [["Chef Weg", "office_rule"]]);
  assert.match(res.skipped[0]!.label, AGREED);
  assert.deepEqual(res.warned.map((w) => [w.chefName, w.label]), [
    ["Chef Z", "kantoor: liever niet bij deze klant (afgesproken door Anna Planner op 29 juni 2099)"],
  ]);
  assert.ok(mails.length > 0);
  for (const mail of mails) assert.doesNotMatch(`${mail.subject} ${words(mail.html)}`, /Chef Weg|liever niet|niet meer bij|afgesproken|Anna Planner/);
});

test("an urgent shift taken by a chef the office would rather not have there: the office reads it, the chef does not", async () => {
  const { chef, client, shift } = await everything();
  await agree({ chefId: chef.id, clientId: client.id }, "penalty");
  const bells = async () => {
    assert.ok((await claimEmergencyShift({ chefId: chef.id, shiftId: shift.id })).ok);
    const rows = await db.select().from(notifications);
    await db.delete(notifications);
    await db.delete(placements).where(eq(placements.shiftId, shift.id));
    await db.update(shifts).set({ status: "open" }).where(eq(shifts.id, shift.id));
    const body = (type: string) => rows.find((n) => n.type === type)!.body!;
    return { office: body("emergency_claimed"), chef: body("shift_confirmed") };
  };
  const during = await bells();
  assert.match(during.office, /\. Let op: kantoor: liever niet bij deze klant \(afgesproken op 29 juni 2099\)$/);
  await db.delete(aiFacts);
  const without = await bells();
  assert.doesNotMatch(without.office, /Let op/);
  assert.equal(during.chef, without.chef);
});

/* ----- "liever niet" and "graag" ------------------------------------------------------ */

test("'liever niet' takes off twenty points and 'graag' adds ten, never below 0 or above 100", () => {
  for (const [base, penalty, boost] of [[75, 55, 85], [100, 80, 100], [12, 0, 22], [0, 0, 10]] as const) {
    assert.deepEqual(
      [factsAdjust(base, { effect: "penalty" }), factsAdjust(base, { effect: "boost" }), factsAdjust(base, { effect: "block" }), factsAdjust(base, undefined)],
      [penalty, boost, base, base],
    );
  }
});

test("'liever niet' and 'graag' move a chef in the list and say why, and stop nobody", async () => {
  const [rather, plain, gladly] = [await sousChef("Chef A"), await sousChef("Chef B"), await sousChef("Chef C")];
  const [client, office] = [await makeClient(), await makeUser()];
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  const list = async () => (await findMatchesForShift(shift.id)).map((m) => [m.chef.id, m.score]);
  const [[, score]] = (await list()) as [[string, number]];
  assert.deepEqual(await list(), [[rather.id, score], [plain.id, score], [gladly.id, score]]);

  await agree({ chefId: rather.id, clientId: client.id }, "penalty");
  await agree({ chefId: gladly.id, clientId: client.id }, "boost");
  assert.deepEqual(await list(), [[gladly.id, score + 10], [plain.id, score], [rather.id, score - 20]]);
  const [first, , last] = (await suggestChefsForShift(shift.id, 5, NOBODY))!.matches;
  assert.equal(first!.reasons[0], "kantoor: graag bij deze klant (afgesproken door Anna Planner op 29 juni 2099)");
  assert.deepEqual(last!.warnings, ["kantoor: liever niet bij deze klant (afgesproken door Anna Planner op 29 juni 2099)"]);
  const search = await matchChefsToRequirement({ roleNeeded: "sous_chef", clientId: client.id });
  assert.deepEqual(search.matches.map((m) => m.chefId), [gladly.id, plain.id, rather.id]);
  assert.equal(search.matches[0]!.score - search.matches[2]!.score, 30);
  assert.match(search.matches[2]!.warnings.join(), /liever niet bij deze klant/);

  // A program takes the chef about whom nobody said "liever niet".
  await db.delete(aiFacts).where(eq(aiFacts.chefId, gladly.id));
  await autofillWeek({ ...PERIOD, actorUserId: office.id });
  const [concept] = await db.select().from(placements);
  assert.equal(concept!.chefId, plain.id);
  const offer = await proposePlacement(shift.id, rather.id, { proposedBy: office.id });
  assert.ok(offer.status === "proposed");
  assert.match(offer.warnings.join(), /liever niet bij deze klant/);
});

test("'liever niet' counts for a favourite of the client too: he does not lead the list, and no program picks him first", async () => {
  flags.MATCHING_FAVORITES_ENABLED = "true";
  const [favourite, other, second] = [await sousChef("Chef A"), await sousChef("Chef B"), await sousChef("Chef C")];
  const client = await makeClient({ favoriteChefIds: [favourite.id, second.id] });
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  const order = async () => (await findMatchesForShift(shift.id)).map((m) => m.chef.id);
  assert.deepEqual(await order(), [favourite.id, second.id, other.id]);
  await agree({ chefId: favourite.id, clientId: client.id }, "penalty");
  assert.deepEqual(await order(), [second.id, other.id, favourite.id]);

  await db.update(clients).set({ favoriteChefIds: [favourite.id] }).where(eq(clients.id, client.id));
  await autofillWeek({ ...PERIOD, actorUserId: (await makeUser()).id });
  assert.notEqual((await db.select().from(placements))[0]!.chefId, favourite.id);
});

test("a rule about one client says nothing at another, and neither does the rule of another chef", async () => {
  const [chef, other] = [await sousChef("Chef A"), await sousChef("Chef B")];
  const [here, there] = [await makeClient(), await makeClient()];
  await agree({ chefId: chef.id, clientId: here.id }, "block");
  const [a, b] = [await makeShift({ clientId: here.id, startsAt: START }), await makeShift({ clientId: there.id, startsAt: START })];
  const found = await checkPlacements(db, [a.id, b.id], [chef.id, other.id]);
  assert.deepEqual([...found].map(([shiftId, perChef]) => [shiftId, [...perChef.keys()]]).filter(([, who]) => who!.length > 0), [
    [a.id, [chef.id]],
  ]);
});

test("a rule with a last day counts for the shift that starts on that day, and not for the one after it", async () => {
  const [chef, client] = [await sousChef("Chef A"), await makeClient()];
  await agree({ chefId: chef.id, clientId: client.id }, "block", { until: "2099-07-01" });
  // 23:30 on the last day, and half an hour after midnight, in Amsterdam.
  const [last, after] = [
    await makeShift({ clientId: client.id, startsAt: new Date("2099-07-01T21:30:00Z") }),
    await makeShift({ clientId: client.id, startsAt: new Date("2099-07-01T22:30:00Z") }),
  ];
  await db.insert(matchIntel).values({ chefId: chef.id, clientId: client.id, wouldRehire: true });
  const found = await checkPlacements(db, [last.id, after.id], [chef.id]);
  assert.deepEqual([found.get(last.id)!.size, found.get(after.id)!.size], [1, 0]);
  assert.deepEqual((await getProvenMatchOpportunities()).map((o) => o.shiftId), [after.id]);
  const search = async (date: string) =>
    (await matchChefsToRequirement({ roleNeeded: "sous_chef", clientId: client.id, date })).matches.length;
  assert.deepEqual([await search("2099-07-01"), await search("2099-07-02")], [0, 1]);
});

test("'liever niet' is no tip either: the client may want this chef back, the office rather not", async () => {
  const [chef, client, other] = [await sousChef("Chef A"), await makeClient(), await makeClient()];
  for (const { id: clientId } of [client, other]) {
    await makeShift({ clientId, startsAt: START });
    await db.insert(matchIntel).values({ chefId: chef.id, clientId, wouldRehire: true });
  }
  const tips = async () => (await getProvenMatchOpportunities()).map((o) => o.clientId).sort();
  await agree({ chefId: chef.id, clientId: client.id }, "boost");
  assert.deepEqual(await tips(), [client.id, other.id].sort());
  await agree({ chefId: chef.id, clientId: client.id }, "penalty");
  assert.deepEqual(await tips(), [other.id], "the agreement is about one client");
});

/* ----- the place in the list ------------------------------------------------------------ */

test("a chef the office does not want there stands last, also as a favourite of the client, whatever the switch", async () => {
  const best = await sousChef("Chef Best", { yearsExperience: 12 });
  const others = [await sousChef("Chef A"), await makeChef({ fullName: "Chef B", vakniveau: "chef_de_partie" })];
  const client = await makeClient({ favoriteChefIds: [best.id] });
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  const order = async (limit?: number) => (await findMatchesForShift(shift.id, { limit })).map((m) => m.chef.id);
  assert.equal((await order())[0], best.id);
  await agree({ chefId: best.id, clientId: client.id }, "block");
  for (const on of [undefined, "true"]) {
    flags.MATCHING_FAVORITES_ENABLED = on;
    assert.deepEqual(await order(), [...others.map((c) => c.id), best.id]);
    const { matches, keptOut } = await rankChefsForShift(shift.id, { limit: 2 });
    assert.deepEqual([matches.map((m) => m.chef.id), keptOut.map((c) => c.id)], [others.map((c) => c.id), [best.id]]);
    assert.deepEqual((await rankChefsForShift(shift.id, { limit: 3 })).keptOut, [], "he is in the list himself");
  }
  // The assistant says who is missing, and why.
  const { data, summary } = await ask<{ matches: { chefId: string }[]; nietMeerBijDezeKlant?: { chefId: string }[] }>("shifts.suggest_chefs", { shiftId: shift.id, limit: 2 }, await actor());
  assert.deepEqual([data.matches.map((m) => m.chefId), data.nietMeerBijDezeKlant?.map((c) => c.chefId)], [others.map((c) => c.id), [best.id]]);
  assert.match(summary, /niet meer bij deze klant \(afspraak van kantoor\): Chef Best\.$/);
});

test("the drawer of a shift names who fell off the list by an agreement, and says nothing without one", async () => {
  await signIn({ role: "owner" });
  const best = await sousChef("Chef Best", { yearsExperience: 12 });
  for (const letter of "ABCDEF") await sousChef(`Chef ${letter}`);
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  const drawer = async () => words(await show(await OpenShiftDrawer({ shiftId: shift.id }), "/admin/business"));
  assert.doesNotMatch(await drawer(), /Niet in deze lijst|afspraak van kantoor/);
  await agree({ chefId: best.id, clientId: client.id }, "block");
  assert.match(await drawer(), /Niet in deze lijst, want niet meer bij deze klant \(afspraak van kantoor\): Chef Best\./);
});

test("on the plan board, the planning page and the shift itself the same line says who fell off, and there he stands last", async () => {
  await signIn({ role: "owner" });
  const best = await sousChef("Chef Best", { yearsExperience: 12 });
  for (const letter of "ABCDEFGHI") await sousChef(`Chef ${letter}`);
  const client = await makeClient({ favoriteChefIds: [best.id] });
  const shift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + 20 * 3_600_000), endsAt: new Date(Date.now() + 27 * 3_600_000) });
  await agree({ chefId: best.id, clientId: client.id }, "block");
  const LINE = /Niet in deze lijst, want niet meer bij deze klant \(afspraak van kantoor\): Chef Best\./;

  const board = await matchesForShiftAction(shift.id);
  assert.deepEqual([board.matches.length, board.keptOut], [8, ["Chef Best"]]);
  assert.match(words(await show(await PlanningPage({ searchParams: Promise.resolve({}) }), "/admin/planning")), LINE);

  const page = async () =>
    words(await show(await ShiftDetailPage({ params: Promise.resolve({ id: shift.id }), searchParams: Promise.resolve({}) }), "/admin/business"));
  // Ten fit on this page, so he is in the list himself: last, also with the points of a favourite.
  const list = (await page()).split("beste matches")[1]!;
  assert.doesNotMatch(list, LINE);
  assert.ok(list.indexOf("Chef Best") > list.indexOf("Chef I"), "last");
  await sousChef("Chef J");
  assert.match(await page(), LINE);
});

test("a chef the office does not want there is a reason why a shift is hard to fill", async () => {
  await signIn({ role: "owner" });
  const [chef, ratherNot, client] = [await sousChef("Chef A"), await sousChef("Chef B"), await makeClient()];
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  await agree({ chefId: chef.id, clientId: client.id }, "block");
  await agree({ chefId: ratherNot.id, clientId: client.id }, "penalty");
  const text = words(await show(await OpenShiftDrawer({ shiftId: shift.id }), "/admin/business"));
  assert.match(text, /Waarom moeilijk te vullen\? 1 kandidaat niet meer bij deze klant \(afspraak van kantoor\)/);
  assert.doesNotMatch(text, /Niet in deze lijst/);
});

test("automatic planning takes the next chef and says that an agreement kept a better one out", async () => {
  const best = await sousChef("Chef Best", { yearsExperience: 12 });
  const next = await makeChef({ fullName: "Chef Next", vakniveau: "chef_de_partie" });
  const lower = await makeChef({ fullName: "Chef Laag", vakniveau: "keukenhulp" });
  const client = await makeClient();
  await makeShift({ clientId: client.id, startsAt: START });
  for (const chef of [best, lower]) await agree({ chefId: chef.id, clientId: client.id }, "block");
  const res = await autofillWeek({ ...PERIOD, actorUserId: (await makeUser()).id });
  assert.deepEqual([res.filled, res.passedOver], [1, { office_rule: 1 }], "the one who fits worse is not missed");
  assert.equal((await db.select().from(placements))[0]!.chefId, next.id);
});

/* ----- the history of a pair --------------------------------------------------------------- */

test("the history of a chef and a client shows the rule next to the block list of the client", async () => {
  const [chef, client] = [await sousChef("Chef A"), await makeClient()];
  const pair = { chefId: chef.id, clientId: client.id };
  assert.equal((await getChefClientHistory(chef.id, client.id)).officeRule, null);
  await agree(pair, "penalty");
  const { history } = await getMatchIntel(chef.id, client.id);
  assert.equal(history.isBlocked, false);
  assert.deepEqual(history.officeRule, {
    effect: "penalty",
    named: "kantoor: liever niet bij deze klant (afgesproken door Anna Planner op 29 juni 2099)",
  });
});
