/**
 * May this chef work this shift? One thing is wrong with the chef, and every route gives the
 * same answer: propose, draft, publish, automatic planning, last week, the chef's yes, the board.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { eq } from "drizzle-orm";

import ChefOpenPage from "@/app/(chef)/chef/open/page";
import { db } from "@/lib/db/client";
import { auditLog, chefAvailability, chefs, clients, notifications, placements, shiftInterests } from "@/lib/db/schema";
import { answerOffer } from "@/lib/domain/chef-response";
import { saveFact } from "@/lib/domain/facts";
import { draftPlacement, findMatchesForShift, proposePlacement } from "@/lib/domain/matching";
import { checkPlacement, checkPlacements } from "@/lib/domain/placement-guard";
import { autofillWeek, copyLastWeek } from "@/lib/domain/roster-autofill";
import { confirmAcceptedForPeriod, publishDraftsForPeriod } from "@/lib/domain/roster-publish";
import { env } from "@/lib/env";
import { en } from "@/lib/i18n/dictionaries/en";
import { nl } from "@/lib/i18n/dictionaries/nl";
import { namedRows, passedOverText, twoConcepts } from "@/lib/publish-skip-label";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, transaction } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";

useDatabase();
const flags = env as Record<string, unknown>;
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: at(-30) }); // the board shows the next four weeks
  flags.CHEF_OPEN_SHIFTS_ENABLED = "true";
});
afterEach(() => {
  mock.timers.reset();
  for (const f of [
    "CHEF_OPEN_SHIFTS_ENABLED",
    "KLANT_BLACKLIST_GATE_ENABLED",
    "COMPLIANCE_HARDGATE_ENABLED",
    "WORKING_TIME_HARDGATE_ENABLED",
    "MATCHING_FAVORITES_ENABLED",
  ]) {
    delete flags[f];
  }
});

const HOUR = 3600_000;
const START = new Date("2099-07-01T08:00:00Z"); // Wednesday, 10:00 in Amsterdam
const at = (h: number) => new Date(START.getTime() + h * HOUR);
const PERIOD = { startUtc: at(-10), endUtc: at(14) }; // that Dutch day
const REASON = "Klant en chef weten ervan, dienst schuift op";

/** Another shift of the chef, in hours from the start of the shift this is about. */
async function alsoWorks(chefId: string, from: number, to: number, status: "confirmed" | "proposed" | "draft" = "confirmed") {
  const client = await makeClient({ companyName: "Hotel Elders" });
  const shift = await makeShift({ clientId: client.id, startsAt: at(from), endsAt: at(to), status: "filled" });
  return makePlacement({ shiftId: shift.id, chefId, status });
}

/** What the office agrees about this chef at this client. */
async function agreed({ chefId, clientId }: Situation, effect: "block" | "penalty") {
  const by = { userId: (await makeUser({ name: "Anna Planner" })).id, rights: new Set(ROLE_GRANTS.owner) };
  assert.ok((await saveFact({ chefId, clientId, effect }, by)).ok);
}

type Situation = { chefId: string; clientId: string };
type Answers = {
  /** What the office reads when it proposes the chef. */
  says: RegExp;
  propose: "proposed" | "blocked";
  withReason: "proposed" | "blocked";
  draft: "draft" | "refused";
  publish: "published" | "blocked" | "conflict" | "klant_blocked" | "office_rule" | "papers" | "working_time";
  /** Automatic planning and last week. */
  program: "picked" | "left out";
  yes: "ok" | "overlap" | "working-time";
  board: "shown" | "hidden";
};

const problems: Record<string, { set: (s: Situation) => Promise<unknown>; expect: Answers }> = {
  "on another shift at that time": {
    set: ({ chefId }) => alsoWorks(chefId, 4, 10),
    expect: { says: /^staat al op een andere dienst: Hotel Elders, wo 1 jul 14:00–20:00$/, propose: "blocked", withReason: "proposed", draft: "draft", publish: "conflict", program: "left out", yes: "overlap", board: "hidden" },
  },
  "away that day": {
    set: ({ chefId }) => db.insert(chefAvailability).values({ chefId, date: new Date("2099-07-01"), available: false }),
    expect: { says: /^heeft wo 1 jul geblokkeerd: bel eerst/, propose: "blocked", withReason: "proposed", draft: "draft", publish: "blocked", program: "left out", yes: "ok", board: "hidden" },
  },
  "on the block list of the client": {
    set: ({ chefId, clientId }) => {
      flags.KLANT_BLACKLIST_GATE_ENABLED = "true";
      return db.update(clients).set({ blockedChefIds: [chefId] }).where(eq(clients.id, clientId));
    },
    expect: { says: /^door deze klant geblokkeerd$/, propose: "blocked", withReason: "proposed", draft: "draft", publish: "klant_blocked", program: "left out", yes: "ok", board: "hidden" },
  },
  "not wanted there any more by the office": {
    set: (s) => agreed(s, "block"),
    expect: { says: /^kantoor: niet meer bij deze klant \(afgesproken door Anna Planner op 30 juni 2099\)$/, propose: "blocked", withReason: "proposed", draft: "draft", publish: "office_rule", program: "left out", yes: "ok", board: "hidden" },
  },
  "rather not there, says the office": {
    set: (s) => agreed(s, "penalty"),
    expect: { says: /^kantoor: liever niet bij deze klant \(afgesproken door Anna Planner op 30 juni 2099\)$/, propose: "proposed", withReason: "proposed", draft: "draft", publish: "published", program: "picked", yes: "ok", board: "shown" },
  },
  "papers not in order": {
    set: async () => void (flags.COMPLIANCE_HARDGATE_ENABLED = "true"),
    expect: { says: /./, propose: "blocked", withReason: "proposed", draft: "draft", publish: "papers", program: "left out", yes: "ok", board: "hidden" },
  },
  "below the level asked": {
    set: ({ chefId }) => db.update(chefs).set({ vakniveau: "commis" }).where(eq(chefs.id, chefId)),
    expect: { says: /^niveau lager dan gevraagd: .*overleg met de klant of kies een andere chef$/, propose: "proposed", withReason: "proposed", draft: "draft", publish: "published", program: "picked", yes: "ok", board: "shown" },
  },
  "six hours of rest": {
    set: ({ chefId }) => alsoWorks(chefId, -12, -6),
    expect: { says: /rust.*volgens dit systeem.*kies een andere chef$/, propose: "proposed", withReason: "proposed", draft: "draft", publish: "published", program: "left out", yes: "ok", board: "shown" },
  },
  "six hours of rest, and the law stops": {
    set: ({ chefId }) => {
      flags.WORKING_TIME_HARDGATE_ENABLED = "true";
      return alsoWorks(chefId, -12, -6);
    },
    expect: { says: /rust.*Dit kan ook niet met een reden$/, propose: "blocked", withReason: "blocked", draft: "refused", publish: "working_time", program: "left out", yes: "working-time", board: "hidden" },
  },
  "six hours of rest, self-employed, and the law stops": {
    set: async ({ chefId }) => {
      flags.WORKING_TIME_HARDGATE_ENABLED = "true";
      await db.update(chefs).set({ employmentType: "zzp" }).where(eq(chefs.id, chefId));
      return alsoWorks(chefId, -12, -6);
    },
    expect: { says: /Werkt als zzp'er: regels voor werktijd gelden mogelijk niet$/, propose: "proposed", withReason: "proposed", draft: "draft", publish: "published", program: "picked", yes: "ok", board: "shown" },
  },
  "nothing wrong": {
    set: async () => undefined,
    expect: { says: /^$/, propose: "proposed", withReason: "proposed", draft: "draft", publish: "published", program: "picked", yes: "ok", board: "shown" },
  },
};

for (const [problem, { set, expect }] of Object.entries(problems)) {
  test(`every route gives the same answer about a chef: ${problem}`, async () => {
    const { user, chef } = await chefLogin({ vakniveau: "sous_chef" });
    const client = await makeClient({ companyName: "Hotel Hier" });
    const shift = await makeShift({ clientId: client.id, startsAt: START });
    const lastWeek = await makeShift({ clientId: client.id, startsAt: at(-7 * 24), status: "completed" });
    await makePlacement({ shiftId: lastWeek.id, chefId: chef.id, status: "completed" });
    const actor = await makeUser();
    await set({ chefId: chef.id, clientId: client.id });

    /** Each route starts without a placement on this shift. */
    const fresh = () => db.delete(placements).where(eq(placements.shiftId, shift.id));
    const by = { proposedBy: actor.id };
    const got: Record<string, string> = {};

    const board = words(await show(await ChefOpenPage({ searchParams: Promise.resolve({}) })));
    got.board = board.includes("Hotel Hier") ? "shown" : "hidden";
    assert.doesNotMatch(board, /Hotel Elders|volgens dit systeem|Anna Planner/, "a chef never reads the words of the office");

    const program: string[] = [];
    for (const plan of [autofillWeek, copyLastWeek]) {
      const res = await plan({ ...PERIOD, actorUserId: actor.id });
      program.push(res.filled === 1 ? "picked" : "left out");
      if (res.filled === 0 && plan === copyLastWeek) assert.match(passedOverText(res.passedOver), /^ 1 chef overgeslagen: /);
      await fresh();
    }
    got.program = program[0]!;
    assert.equal(program[0], program[1], "automatic planning and last week");

    got.draft = (await draftPlacement(shift.id, chef.id, by)).status;
    await fresh();

    await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "draft" });
    const week = await publishDraftsForPeriod({ ...PERIOD, actorUserId: actor.id });
    got.publish = week.published === 1 ? "published" : week.skipped[0]!.reason;
    await fresh();

    const offer = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" });
    const yes = await answerOffer({ chefUserId: user.id, placementId: offer.id, answer: "accepted" });
    got.yes = yes.ok ? "ok" : yes.error;
    await fresh();

    const proposed = await proposePlacement(shift.id, chef.id, by);
    got.propose = proposed.status;
    await fresh();
    const withReason = await proposePlacement(shift.id, chef.id, {
      ...by,
      override: { overriddenBy: actor.id, reason: REASON },
    });
    got.withReason = withReason.status;

    const { says, ...answers } = expect;
    assert.deepEqual(got, answers);
    const read = proposed.status === "blocked" ? proposed.blockers : "warnings" in proposed ? proposed.warnings : [];
    assert.match(read[0] ?? "", says);
  });
}

test("which other shifts of the chef count", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const clientId = (await makeClient()).id;
  const shift = await makeShift({ clientId, startsAt: START }); // eight hours
  const kinds = async () => ((await checkPlacement(db, shift.id, [chef.id])).get(chef.id) ?? []).map((f) => f.kind);
  const cases: [string, Parameters<typeof makeShift>[0], "confirmed" | "completed", string[]][] = [
    ["ends when this one starts", { clientId, startsAt: at(-3), endsAt: at(0) }, "confirmed", []],
    ["starts when this one ends", { clientId, startsAt: at(8), endsAt: at(11) }, "confirmed", []],
    ["one minute into it", { clientId, startsAt: at(-3), endsAt: at(1 / 60) }, "confirmed", ["overlap"]],
    ["at the same time, but cancelled", { clientId, startsAt: START, status: "cancelled" }, "confirmed", []],
    ["worked, six hours before", { clientId, startsAt: at(-14), endsAt: at(-6) }, "completed", ["rest"]],
  ];
  for (const [what, other, status, expected] of cases) {
    await makePlacement({ shiftId: (await makeShift(other)).id, chefId: chef.id, status });
    assert.deepEqual(await kinds(), expected, what);
    await db.delete(placements);
  }
  await makePlacement({ shiftId: shift.id, chefId: chef.id });
  assert.deepEqual(await kinds(), [], "the shift itself");
  await db.delete(placements);
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "completed" });
  assert.deepEqual(await kinds(), ["full"], "somebody else worked it");
});

test("the heaviest finding comes first", async () => {
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  const chef = await makeChef({ vakniveau: "commis" });
  await alsoWorks(chef.id, -12, -6);
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  const found = (await checkPlacement(db, shift.id, [chef.id])).get(chef.id)!;
  assert.deepEqual(found.map((f) => [f.kind, f.weight]), [["rest", "stop"], ["level", "warn"]]);
});

test("publishing a week: an offer elsewhere counts, two concepts at one time become one offer, the rest goes out", async () => {
  const [offered, double, free] = [await makeChef(), await makeChef(), await makeChef()];
  const clientId = (await makeClient()).id;
  await alsoWorks(offered.id, 4, 10, "proposed");
  for (const chef of [offered, double, double, free]) {
    const shift = await makeShift({ clientId, startsAt: START });
    await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "draft" });
  }
  const res = await publishDraftsForPeriod({ ...PERIOD, actorUserId: (await makeUser()).id });
  assert.deepEqual([res.total, res.published], [4, 2]);
  assert.deepEqual(new Set(res.skipped.map((s) => s.chefName)), new Set([offered.fullName, double.fullName]));
  for (const s of res.skipped) assert.match(`${s.reason}: ${s.label}`, /^conflict: heeft al een voorstel voor een andere dienst/);
  assert.deepEqual(new Set(res.warned.map((w) => `${w.chefName}: ${w.label}`)), new Set(
    [double, free].map((c) => `${c.fullName}: geen niveau ingevuld: vul het aan op het chefprofiel`),
  ));
});

test("two people publish the same week at the same moment: one offer, one mail", async () => {
  const chef = await makeChef();
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "draft" });
  const actorUserId = (await makeUser()).id;
  const publish = async () => (await publishDraftsForPeriod({ ...PERIOD, actorUserId })).published;
  const late = await rivalFirst(async () => {
    assert.equal(await publish(), 1);
    await db.update(placements).set({ status: "accepted" }); // the chef is quick
  }, publish);
  assert.equal(late, 0);
  assert.equal((await db.select().from(placements))[0]!.status, "accepted");
  assert.equal(mails.filter((m) => m.to.includes(chef.email!)).length, 1);
});

/* ----- automatic planning ---------------------------------------------------------- */

test("automatic planning takes the next chef when the best one has too little rest, and says so", async () => {
  const best = await makeChef({ vakniveau: "sous_chef" });
  const next = await makeChef({ vakniveau: "chef_de_partie" });
  await alsoWorks(best.id, -12, -6);
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  assert.deepEqual((await findMatchesForShift(shift.id)).map((m) => m.chef.id), [best.id, next.id]);
  const res = await autofillWeek({ ...PERIOD, actorUserId: (await makeUser()).id });
  assert.deepEqual([res.filled, res.passedOver], [1, { rest: 1 }]);
  const [draft] = await db.select().from(placements).where(eq(placements.shiftId, shift.id));
  assert.equal(draft!.chefId, next.id);
});

test("automatic planning takes the next chef when the best one has an offer for another shift at that time", async () => {
  const best = await makeChef({ vakniveau: "sous_chef" });
  const next = await makeChef({ vakniveau: "chef_de_partie" });
  await alsoWorks(best.id, 4, 10, "proposed");
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  assert.equal((await autofillWeek({ ...PERIOD, actorUserId: (await makeUser()).id })).filled, 1);
  const [draft] = await db.select().from(placements).where(eq(placements.shiftId, shift.id));
  assert.equal(draft!.chefId, next.id);
});

test("automatic planning does not fill a week with one chef past 60 hours", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const clientId = (await makeClient()).id;
  // Monday to Sunday, ten hours a day.
  for (let day = 5; day <= 11; day++) await makeShift({ clientId, startsAt: at(24 * day), endsAt: at(24 * day + 10) });
  const week = { startUtc: at(24 * 5 - 10), endUtc: at(24 * 12 - 10) };
  const res = await autofillWeek({ ...week, actorUserId: (await makeUser()).id });
  assert.deepEqual([res.openSlotsBefore, res.filled, res.passedOver], [7, 6, { long_week: 1 }]);
  assert.equal(await db.$count(placements, eq(placements.chefId, chef.id)), 6);
});

test("the early and the late chef of last week both come back, and nobody is called left out", async () => {
  const clientId = (await makeClient()).id;
  const [early, late, away] = [await makeChef(), await makeChef(), await makeChef()];
  const shiftsOf = async (week: number) => {
    const day = 24 * 7 * week;
    return [
      await makeShift({ clientId, startsAt: at(day - 3), endsAt: at(day + 5) }),
      await makeShift({ clientId, startsAt: at(day + 5), endsAt: at(day + 13), headcount: 2 }),
    ] as const;
  };
  const [earlyThen, lateThen] = await shiftsOf(-1);
  await makePlacement({ shiftId: earlyThen.id, chefId: early.id, status: "completed" });
  for (const chef of [late, away]) await makePlacement({ shiftId: lateThen.id, chefId: chef.id, status: "completed" });
  await db.insert(chefAvailability).values({ chefId: away.id, date: new Date("2099-07-01"), available: false });
  const [earlyNow, lateNow] = await shiftsOf(0);

  const copy = async () => copyLastWeek({ ...PERIOD, actorUserId: (await makeUser()).id });
  const res = await copy();
  assert.deepEqual([res.filled, res.passedOver], [2, { away: 1 }]);
  const rows = await db.select().from(placements).where(eq(placements.status, "draft"));
  assert.deepEqual(new Map(rows.map((r) => [r.shiftId, r.chefId])), new Map([[earlyNow.id, early.id], [lateNow.id, late.id]]));
  // The open place is still open: the chef who has a concept there is not counted again.
  assert.equal((await copy()).filled, 0);
});

test("two people fill the same week at the same moment: one chef for each place", async () => {
  for (let i = 0; i < 3; i++) await makeChef({ vakniveau: "sous_chef" });
  const clientId = (await makeClient()).id;
  const shift = await makeShift({ clientId, startsAt: START });
  const lastWeek = await makeShift({ clientId, startsAt: at(-7 * 24), status: "completed", headcount: 2 });
  for (const chef of await db.select().from(chefs)) {
    await makePlacement({ shiftId: lastWeek.id, chefId: chef.id, status: "completed" });
  }
  const actorUserId = (await makeUser()).id;
  for (const plan of [autofillWeek, copyLastWeek]) {
    const run = async (): Promise<Pick<Awaited<ReturnType<typeof copyLastWeek>>, "filled" | "passedOver">> =>
      plan({ ...PERIOD, actorUserId });
    const late = await rivalFirst(async () => assert.equal((await run()).filled, 1), run);
    assert.deepEqual([late.filled, late.passedOver], [0, {}]);
    assert.equal(await db.$count(placements, eq(placements.shiftId, shift.id)), 1);
    await db.delete(placements).where(eq(placements.shiftId, shift.id));
  }
});

/* ----- what the office reads ------------------------------------------------------ */

test("a chef with too little rest is in the list with the reason, not hidden", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  await alsoWorks(chef.id, -12, -6);
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  const [match] = await findMatchesForShift(shift.id);
  assert.equal(match!.chef.id, chef.id);
  assert.match(match!.warnings[0]!, /rust/);
});

test("a concept on another shift is something to know, never in the way of a person", async () => {
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  const actor = await makeUser();
  const [same, before] = [await makeChef({ vakniveau: "sous_chef" }), await makeChef({ vakniveau: "sous_chef" })];
  await alsoWorks(same.id, 4, 10, "draft");
  await alsoWorks(before.id, -12, -6, "draft");
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START, headcount: 3 });
  const list = await findMatchesForShift(shift.id);
  for (const [chef, says] of [
    [same, /^staat als concept op een andere dienst: Hotel Elders, wo 1 jul 14:00–20:00$/],
    [before, /rust.*Dat komt door een concept op een andere dienst$/],
  ] as const) {
    const found = list.find((m) => m.chef.id === chef.id)!.findings;
    assert.deepEqual(found.map((f) => f.weight), ["warn"]);
    assert.match(found[0]!.label, says);
    const drafted = await draftPlacement(shift.id, chef.id, { proposedBy: actor.id });
    assert.ok(drafted.status === "draft" && drafted.findings.some((f) => says.test(f.label)));
    await db.delete(placements).where(eq(placements.shiftId, shift.id));
    assert.equal((await proposePlacement(shift.id, chef.id, { proposedBy: actor.id })).status, "proposed");
  }
});

test("what a chef promised still counts next to a concept: an offer or a yes keeps its weight", async () => {
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  await alsoWorks(chef.id, -12, -6);
  await alsoWorks(chef.id, 14, 18, "draft");
  await alsoWorks(chef.id, 4, 10, "proposed");
  const found = (await checkPlacement(db, shift.id, [chef.id], { alsoCount: ["draft", "proposed"] })).get(chef.id)!;
  assert.equal(found.find((f) => f.kind === "rest")!.weight, "stop");
  assert.equal(found.find((f) => f.kind === "overlap")!.weight, "reason");
});

test("automatic planning gives nobody a second concept at the same time, or one with too little rest", async () => {
  const [same, before, free] = [
    await makeChef({ vakniveau: "sous_chef" }),
    await makeChef({ vakniveau: "sous_chef" }),
    await makeChef({ vakniveau: "chef_de_partie" }),
  ];
  await alsoWorks(same.id, 4, 10, "draft");
  await alsoWorks(before.id, -12, -6, "draft");
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  for (const gate of [undefined, "true"]) {
    flags.WORKING_TIME_HARDGATE_ENABLED = gate;
    const res = await autofillWeek({ ...PERIOD, actorUserId: (await makeUser()).id });
    assert.deepEqual([res.filled, res.passedOver], [1, { rest: 1 }]);
    const mine = eq(placements.shiftId, shift.id);
    assert.deepEqual((await db.select().from(placements).where(mine)).map((p) => p.chefId), [free.id]);
    await db.delete(placements).where(mine);
  }
});

test("the block list of the client is named once, whichever switch is on", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const client = await makeClient({ blockedChefIds: [chef.id] });
  const shift = await makeShift({ clientId: client.id, startsAt: START });
  const named = async () => (await findMatchesForShift(shift.id))[0]!.warnings.filter((w) => /klant geblokkeerd/.test(w)).length;
  flags.KLANT_BLACKLIST_GATE_ENABLED = "true";
  assert.equal(await named(), 1);
  flags.MATCHING_FAVORITES_ENABLED = "true";
  assert.equal(await named(), 1);
  delete flags.KLANT_BLACKLIST_GATE_ENABLED;
  assert.equal(await named(), 1);
});

test("no 36 hours of rest in a week asks for a reason once the law stops", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  // Six short shifts in the six days before.
  for (let day = 1; day <= 6; day++) await alsoWorks(chef.id, -24 * day, -24 * day + 4);
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START, endsAt: at(4) });
  const weekly = async () => (await checkPlacement(db, shift.id, [chef.id])).get(chef.id)!.find((f) => f.kind === "weekly_rest")!;
  assert.equal((await weekly()).weight, "warn");
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  assert.equal((await weekly()).weight, "reason");
  const actor = await makeUser();
  assert.equal((await proposePlacement(shift.id, chef.id, { proposedBy: actor.id })).status, "blocked");
  const override = { overriddenBy: actor.id, reason: REASON };
  assert.equal((await proposePlacement(shift.id, chef.id, { proposedBy: actor.id, override })).status, "proposed");
  const [line] = (await db.select().from(auditLog)).filter((a) => a.action === "placements.compliance_override");
  assert.match(JSON.stringify(line!.after), /36 uur/);
});

test("confirming a week names who was left out and why", async () => {
  const chef = await makeChef({ fullName: "Chef Dubbel" });
  await alsoWorks(chef.id, 4, 10);
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  const res = await confirmAcceptedForPeriod({ ...PERIOD, actorUserId: (await makeUser()).id });
  assert.equal(res.confirmed, 0);
  assert.match(namedRows(res.skipped, "niet bevestigd"), /^ 1 niet bevestigd \(Chef Dubbel: .*andere dienst.*\)\.$/);
});

test("the words about a week that was planned by a program", () => {
  assert.equal(passedOverText({}), "");
  assert.equal(passedOverText({ rest: 1 }), " 1 chef overgeslagen: te weinig rust of te veel uren.");
  assert.equal(
    passedOverText({ rest: 1, long_week: 2, away: 1 }),
    " 4 chefs overgeslagen: 3 te weinig rust of te veel uren, 1 niet beschikbaar.",
  );
  assert.equal(namedRows([], "overgeslagen"), "");
  const rows = [["A", "x"], ["B", "y"], ["A", "x"], ["C", "x"]].map(([chefName, label]) => ({ chefName: chefName!, label: label! }));
  assert.equal(namedRows(rows, "overgeslagen"), " 4 overgeslagen (A, C: x; B: y).", "each reason once");
});

test("a hundred chefs take as many questions to the database as one", async () => {
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  const second = await makeShift({ clientId: (await makeClient()).id, startsAt: at(48) });
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) ids.push((await makeChef()).id);
  flags.COMPLIANCE_HARDGATE_ENABLED = "true";
  const count = async (shiftIds: string[], chefIds: string[]) => {
    let n = 0;
    const conn = new Proxy(db, {
      get(target, key) {
        if (key === "select" || key === "query") n++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await checkPlacements(conn, shiftIds, chefIds);
    return n;
  };
  const one = await count([shift.id], ids.slice(0, 1));
  assert.ok(one > 0);
  assert.equal(await count([shift.id, second.id], ids), one);

  // Who agreed the rules is one more, however many there are.
  await agreed({ chefId: ids[0]!, clientId: shift.clientId }, "block");
  assert.equal(await count([shift.id], ids.slice(0, 1)), one + 1);
  for (const chefId of ids) await agreed({ chefId, clientId: second.clientId }, "block");
  assert.equal(await count([shift.id, second.id], ids), one + 1);
});

/* ----- at the same moment ------------------------------------------------------- */

async function rivalFirst<T>(rival: () => Promise<unknown>, action: () => Promise<T>): Promise<T> {
  const run = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = run;
    await rival();
    return run(fn);
  };
  try {
    return await action();
  } finally {
    transaction.run = run;
  }
}

test("two shifts that together go over 60 hours a week: the second does not go through", async () => {
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  const planner = await signIn({ role: "owner" });
  const user = await makeUser({ kind: "chef" });
  const chef = await makeChef({ userId: user.id, fullName: "Chef Vol", vakniveau: "sous_chef" });
  // Monday to Thursday twelve hours, so there is room for one long day more.
  for (const day of [-2, -1, 0, 1]) await alsoWorks(chef.id, 24 * day, 24 * day + 12);
  const offer = async (day: number) => {
    const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: at(24 * day), endsAt: at(24 * day + 11) });
    return { shift, placement: await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" }) };
  };
  const say = (placementId: string) => answerOffer({ chefUserId: user.id, placementId, answer: "accepted" });
  const friday = await offer(2);
  const saturday = await offer(3);

  assert.deepEqual(await rivalFirst(() => say(friday.placement.id), () => say(saturday.placement.id)), {
    ok: false,
    error: "working-time",
  });
  const [kept] = await db.select().from(placements).where(eq(placements.id, saturday.placement.id));
  assert.equal(kept!.status, "proposed");
  // The chef gave an answer, so the office hears it.
  const bells = (await db.select().from(notifications)).filter((n) => n.type === "offer_refused_working_time");
  assert.deepEqual(bells.map((b) => [b.userId, b.title, b.actionUrl]), [
    [planner.id, "Chef Vol wil werken, maar dat mag niet", `/admin/business/shifts/${saturday.shift.id}`],
  ]);
  assert.match(bells[0]!.body!, /uur.*Het voorstel staat nog open\.$/);
  // Pressing again is no news.
  await say(saturday.placement.id);
  assert.equal(await db.$count(notifications, eq(notifications.type, "offer_refused_working_time")), 1);

  await db.update(placements).set({ status: "proposed" }).where(eq(placements.id, friday.placement.id));
  await db.delete(placements).where(eq(placements.id, saturday.placement.id));
  const late = await rivalFirst(
    () => say(friday.placement.id),
    () => proposePlacement(saturday.shift.id, chef.id, { proposedBy: planner.id, override: { overriddenBy: planner.id, reason: REASON } }),
  );
  assert.equal(late.status, "blocked");
});

/* ----- the board of the chef ------------------------------------------------------ */

test("interest from a page that was open for a while is checked again, in words for the chef", async () => {
  const { chef } = await chefLogin({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  const page = async (claim?: string) => ChefOpenPage({ searchParams: Promise.resolve({ claim }) });
  const press = actionOf(await page(), { button: nl.shifts.expressInterest });
  const form = new FormData();
  form.set("shiftId", shift.id);

  await alsoWorks(chef.id, 4, 10);
  const url = await redirectOf(press(form));
  assert.equal(url, "/chef/open?claim=conflict");
  assert.ok(words(await show(await page("conflict"))).includes(nl.shifts.claim.conflict));
  assert.equal(await db.$count(shiftInterests), 0);

  await db.delete(placements);
  assert.doesNotMatch(await redirectOf(press(form)), /claim=/);
  assert.equal(await db.$count(shiftInterests), 1);
});

test("when papers close every open shift, the chef reads that instead of 'no open shifts'", async () => {
  await chefLogin({ vakniveau: "sous_chef" });
  await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  flags.COMPLIANCE_HARDGATE_ENABLED = "true";
  const text = words(await show(await ChefOpenPage({ searchParams: Promise.resolve({}) })));
  assert.ok(text.includes(nl.shifts.openNeedsPapers));
  assert.ok(!text.includes(nl.shifts.emptyOpen));
});

test("a chef who cannot take a shift because of working time reads it in both languages", () => {
  for (const t of [nl, en]) {
    assert.ok(t.shifts.claim.working_time && t.shiftDetail.errWorkingTime);
  }
});

/* ----- two concepts of one chef ---------------------------------------------------- */

test("two concepts with too little rest between them: the office reads what publishing will do, and it does that", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const clientId = (await makeClient()).id;
  const [early, late] = [await makeShift({ clientId, startsAt: at(-9), endsAt: at(-6) }), await makeShift({ clientId, startsAt: START })];
  for (const shift of [early, late]) await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "draft" });
  const says = async () => twoConcepts((await checkPlacement(db, late.id, [chef.id], { alsoCount: ["draft", "proposed"] })).get(chef.id)!);
  const publish = async () => (await publishDraftsForPeriod({ ...PERIOD, actorUserId: (await makeUser()).id })).published;

  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  assert.deepEqual(await says(), [
    "van concepten die samen te weinig rust of te veel uren geven gaat bij publiceren de eerste weg, de latere wordt overgeslagen",
  ]);
  assert.equal(await publish(), 1);
  assert.equal((await db.select().from(placements).where(eq(placements.shiftId, late.id)))[0]!.status, "draft");

  // Without the switch both go out, so there is nothing to say about it.
  await db.update(placements).set({ status: "draft" });
  delete flags.WORKING_TIME_HARDGATE_ENABLED;
  assert.deepEqual(await says(), []);
  assert.equal(await publish(), 2);
});
