/** Concepts on the planning board: an older answer survives them, and what the assistant did goes back with one click. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { withTx } from "@/lib/db/tx";
import { auditLog, chefAvailability, chefEvents, escalations, placements, shifts, users } from "@/lib/db/schema";
import { listOpenEscalations } from "@/lib/domain/emergencies";
import { draftPlacement, proposePlacement } from "@/lib/domain/matching";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { autofillWeek } from "@/lib/domain/roster-autofill";
import { clearDraftsForPeriod, publishDraftsForPeriod, removeDraftPlacement } from "@/lib/domain/roster-publish";
import { cancelShiftAndPlacements } from "@/lib/domain/shift-status";
import { addDaysToKey, amsterdamCalendarDayUTC, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { calls, says, type Step } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { assistantOn, decide, send, undo } from "./_assistant";

useDatabase();
/** Monday 11 January 2027. The week after it is "volgende week". */
const day = (n: number, time: string) => parseDutchDateTime(addDaysToKey("2027-01-11", n), time)!;
beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: day(0, "09:00") });
});

const WEEK = { startUtc: day(7, "00:00"), endUtc: day(14, "00:00") };
/** On Friday next week, 17:00 to 23:00. */
const friday = (clientId: string, headcount = 1, from = "17:00", to = "23:00") => makeShift({ clientId, headcount, startsAt: day(11, from), endsAt: day(11, to) });
const rowOf = async (id: string) => (await db.select().from(placements).where(eq(placements.id, id)))[0];
const board = async () => (await db.select().from(placements).where(eq(placements.status, "draft"))).map((p) => `${p.chefId} ${p.shiftId}`).sort();

const concept = (input: object) => calls("roster__concept", input);
const planner = (t: TestContext, script: Step[]) => assistantOn(t, script, { AI_ACTS: "planning" });
type Reply = Awaited<ReturnType<typeof send>>;
/** The action with the button "Ongedaan maken". */
const button = ({ messages }: Reply) => messages!.findLast((m) => m.undo)!.undo!.id;

/* ----- the older answer ------------------------------------------------------- */

/** A chef who refused this shift, with a concept over it. */
async function conceptOverRefusal() {
  const [office, before] = [await makeUser(), await makeUser()];
  const { id: shiftId } = await friday((await makeClient()).id);
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const refused = await makePlacement({
    ...{ shiftId, chefId: chef.id, status: "rejected", proposedBy: before.id, matchScore: 71, notes: "Belt liever eerst", declineReason: "te_ver" },
    ...{ respondedAt: day(-3, "10:15"), proposedAt: day(-4, "09:00"), changedFrom: { city: "Utrecht" } },
  });
  for (const matchScore of [80, 90]) await draftPlacement(shiftId, chef.id, { proposedBy: office.id, matchScore });
  const row = await rowOf(refused.id);
  assert.deepEqual([row!.status, row!.matchScore, row!.notes, row!.respondedAt], ["draft", 90, null, null]);
  return { office, before, shiftId, chef, refused };
}
const same = async (refused: typeof placements.$inferSelect, but: Partial<typeof placements.$inferSelect> = {}) => {
  const { updatedAt: _, ...now } = (await rowOf(refused.id))!;
  const { updatedAt: __, ...then } = refused;
  assert.deepEqual(now, { ...then, ...but });
};

test("a refusal is there again after a concept was put over it and taken off, whichever way it goes", async () => {
  const ways: Record<string, (c: Awaited<ReturnType<typeof conceptOverRefusal>>) => Promise<unknown>> = {
    "taken off": ({ refused, office }) => removeDraftPlacement({ placementId: refused.id, actorUserId: office.id }),
    "the week cleared": ({ office }) => clearDraftsForPeriod({ ...WEEK, actorUserId: office.id }),
    "cancelled by the office": ({ refused, office }) => transitionPlacement({ placementId: refused.id, newStatus: "cancelled", actorUserId: office.id }),
    "the shift cancelled": ({ shiftId }) => withTx((tx) => cancelShiftAndPlacements(shiftId, null, tx)),
  };
  for (const [name, way] of Object.entries(ways)) {
    const made = await conceptOverRefusal();
    await way(made);
    await same(made.refused).catch((err: Error) => assert.fail(`${name}: ${err.message}`));
  }
  assert.equal(mails.length, 0);
});

test("whoever proposed the chef then can be gone by now", async () => {
  const { office, before, refused } = await conceptOverRefusal();
  await db.delete(users).where(eq(users.id, before.id));
  await removeDraftPlacement({ placementId: refused.id, actorUserId: office.id });
  await same(refused, { proposedBy: null });
});

test("once a concept is an offer the older answer is over", async () => {
  const published = await conceptOverRefusal();
  await publishDraftsForPeriod({ ...WEEK, actorUserId: published.office.id });
  const proposed = await conceptOverRefusal();
  await proposePlacement(proposed.shiftId, proposed.chef.id, { proposedBy: proposed.office.id });
  for (const { refused } of [published, proposed]) {
    const row = await rowOf(refused.id);
    assert.deepEqual([row!.status, row!.beforeDraft], ["proposed", null]);
  }
  assert.deepEqual(await removeDraftPlacement({ placementId: published.refused.id, actorUserId: published.office.id }), []);
});

test("the log says who took concepts off, and an empty week leaves no line", async () => {
  const { office, refused } = await conceptOverRefusal();
  assert.equal((await clearDraftsForPeriod({ ...WEEK, actorUserId: office.id })).length, 1);
  await clearDraftsForPeriod({ ...WEEK, actorUserId: office.id });
  const lines = await db.select().from(auditLog).where(eq(auditLog.action, "placements.drafts_cleared"));
  assert.deepEqual(lines.map((l) => [l.userId, l.resourceId]), [[office.id, refused.id]]);
});

/* ----- why a place stayed empty ------------------------------------------------ */

test("a place that stays empty says who came closest and what is in the way", async () => {
  const client = await makeClient({ companyName: "Hotel Noord" });
  const chef = await makeChef({ vakniveau: "sous_chef", fullName: "Sofie Kok" });
  const elsewhere = await makeShift({ clientId: (await makeClient({ companyName: "Hotel Zuid" })).id, startsAt: day(11, "05:00"), endsAt: day(11, "11:00"), status: "filled" });
  await makePlacement({ shiftId: elsewhere.id, chefId: chef.id });
  const shift = await friday(client.id, 2);
  const { picks, empty } = await autofillWeek({ ...WEEK, actorUserId: (await makeUser()).id });
  assert.deepEqual(picks, []);
  assert.deepEqual(empty.map((e) => [e.shiftId, e.client, e.open]), [[shift.id, "Hotel Noord", 2]]);
  assert.match(empty[0]!.closest[0]!.why, /rust/);
  assert.equal(empty[0]!.closest[0]!.chefName, "Sofie Kok");
});

/* ----- through the chat ------------------------------------------------------------ */

/** Three places at Hotel Noord on Friday, and two chefs who can come. */
async function week() {
  const client = await makeClient({ companyName: "Hotel Noord" });
  const chefs = [await makeChef({ vakniveau: "sous_chef", fullName: "Jo Kok" }), await makeChef({ vakniveau: "sous_chef", fullName: "Sam Pan" })];
  return { client, chefs, shift: await friday(client.id, 3) };
}

test("'vul volgende week' runs at once, says what stayed empty, and one click takes it off again", async (t) => {
  await signIn({ role: "owner" });
  await week();
  const claude = planner(t, [concept({ action: "fill", period: "next_week" }), says("Klaar.")]);
  const reply = await send({ text: "Vul volgende week" });
  assert.deepEqual(reply.actions, []);
  assert.equal((await board()).length, 2);
  const heard = JSON.stringify(claude.requests[1]!.body.messages.at(-1));
  assert.match(heard, /2 van 3 open plekken van volgende week gevuld met concepten\. Leeg: vrijdag 22 januari om 17:00 bij Hotel Noord, 1 x Sous-chef\./);
  assert.equal(mails.length, 0);

  const back = await undo(button(reply));
  assert.match(back.outcome!, /^Ongedaan gemaakt: (Jo Kok|Sam Pan) op vrijdag 22 januari om 17:00 bij Hotel Noord; /);
  assert.deepEqual(await db.select().from(placements), []);
});

test("a chef who was invited since then stays, and is named", async (t) => {
  await signIn({ role: "owner" });
  const { chefs: [jo, sam], shift } = await week();
  planner(t, [concept({ action: "fill", period: "next_week" }), says("Klaar.")]);
  const reply = await send({ text: "Vul volgende week" });
  await proposePlacement(shift.id, jo!.id, { proposedBy: (await makeUser()).id });
  const back = await undo(button(reply));
  assert.equal(back.outcome, "Ongedaan gemaakt: Sam Pan op vrijdag 22 januari om 17:00 bij Hotel Noord. Niet teruggezet: Jo Kok op vrijdag 22 januari om 17:00 bij Hotel Noord is daarna veranderd.");
  assert.deepEqual((await db.select().from(placements)).map((p) => [p.chefId, p.status]), [[jo!.id, "proposed"]]);
  assert.ok(sam);
});

test("clearing a week asks first, and undo puts every concept back", async (t) => {
  const me = await signIn({ role: "owner" });
  const { client } = await week();
  for (const [from, to] of [["08:00", "12:00"], ["12:00", "16:00"]]) await friday(client.id, 1, from, to);
  await autofillWeek({ ...WEEK, actorUserId: (await makeUser()).id });
  const before = await board();
  assert.ok(before.length >= 4, `${before.length} concepts`);

  planner(t, [concept({ action: "clear", period: "next_week" }), says("Weg.")]);
  const asked = await send({ text: "Wis de concepten van volgende week" });
  assert.deepEqual(await board(), before);
  const [{ id, card }] = asked.actions as [NonNullable<Reply["actions"]>[number]];
  assert.equal(card.title, "Concepten van volgende week weghalen");
  assert.equal(card.lines.find((l) => l.label === "Aantal")!.value, String(before.length));

  const gone = await decide(id, "approve");
  assert.deepEqual(await board(), []);
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "placements.drafts_cleared"));
  assert.equal(line!.userId, me.id);

  const back = await undo(button(gone));
  assert.equal(back.outcome, `Ongedaan gemaakt: ${before.length} concepten.`);
  assert.deepEqual(await board(), before);
});

test("a place that somebody else took since then stays taken", async (t) => {
  await signIn({ role: "owner" });
  const { client, chefs: [jo, sam] } = await week();
  const shift = await friday(client.id, 1, "08:00", "12:00");
  await draftPlacement(shift.id, jo!.id, { proposedBy: (await makeUser()).id });
  planner(t, [concept({ action: "remove", shiftId: shift.id, chefId: jo!.id }), says("Weg.")]);
  const reply = await send({ text: "Haal Jo van die dienst" });
  assert.deepEqual(await board(), []);
  await makePlacement({ shiftId: shift.id, chefId: sam!.id });
  const back = await undo(button(reply));
  assert.deepEqual([back.status, back.error], [409, "Er is niets teruggezet. Niet teruggezet: Jo Kok op vrijdag 22 januari om 08:00 bij Hotel Noord is daarna veranderd."]);
  assert.deepEqual(await board(), []);
});

test("one chef on one shift, with what to look at when it is published; a full shift takes nobody", async (t) => {
  await signIn({ role: "owner" });
  const { client, chefs: [jo, sam], shift } = await week();
  const early = await friday(client.id, 1, "14:00", "18:00");
  await makePlacement({ shiftId: early.id, chefId: jo!.id });
  const put = (chefId: string, shiftId: string) => concept({ action: "put", shiftId, chefId });
  const claude = planner(t, [put(jo!.id, shift.id), says("Staat."), put(sam!.id, early.id), says("Vol.")]);
  await send({ text: "Zet Jo neer" });
  assert.deepEqual(await board(), [`${jo!.id} ${shift.id}`]);
  const heard = (i: number) => JSON.stringify(claude.requests[i]!.body.messages.at(-1));
  assert.match(heard(1), /Jo Kok staat als concept op vrijdag 22 januari om 17:00 bij Hotel Noord\. Let op bij publiceren: staat al op een andere dienst/);
  await send({ text: "En Sam op de vroege" });
  assert.match(heard(3), /geen plek vrij/);
  assert.equal((await board()).length, 1);
});

/* ----- who works on a shift --------------------------------------------------------- */

const flags = env as Record<string, unknown>;
const NEWS = ["SHIFT_NEWS_CHEF_ENABLED", "SHIFT_NEWS_CLIENT_ENABLED"];
afterEach(() => {
  for (const name of NEWS) delete flags[name];
});
const act = (name: string, input: object) => calls(name.replace(".", "__"), input);
/** Asks, and gives the one card that came of it. */
async function askFor(t: TestContext, name: string, input: object) {
  const claude = planner(t, [act(name, input), says("Klaar.")]);
  const reply = await send({ text: "Doe het" });
  const [action] = reply.actions!;
  /** What the model read when there was no card. */
  const refused = () => JSON.stringify(claude.requests[1]!.body.messages.at(-1));
  return { action, refused };
}
const lastWords = (reply: Reply) => reply.messages!.map((m) => m.content).join("\n");
const statusOf = async (id: string) => (await rowOf(id))!.status;

test("five said yes and one of them cannot: four are confirmed, and the fifth is named on the card and after it", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  const shift = await friday(client.id, 5);
  const yes = [];
  for (const fullName of ["An", "Bo", "Cem", "Dana", "Eva"]) {
    const chef = await makeChef({ vakniveau: "sous_chef", fullName });
    yes.push({ chef, placement: await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" }) });
  }
  const cem = yes[2]!;
  await db.insert(chefAvailability).values({ chefId: cem.chef.id, date: amsterdamCalendarDayUTC(shift.startsAt), available: false });

  const { action } = await askFor(t, "placements.confirm_accepted", { period: "next_week" });
  const items = action!.card.items!;
  assert.equal(items.length, 5);
  assert.deepEqual(items.filter((i) => i.leftOut).map((i) => i.label), ["Cem op vrijdag 22 januari om 17:00 bij Hotel Noord"]);
  assert.ok(!action!.card.recipients.some((to) => to.includes(cem.chef.email!)));
  const done = await decide(action!.id, "approve");
  assert.match(lastWords(done), /4 van 5 gedaan: .*Overgeslagen: Cem op vrijdag/);
  assert.deepEqual(await Promise.all(yes.map(({ placement }) => statusOf(placement.id))), ["confirmed", "confirmed", "accepted", "confirmed", "confirmed"]);
});

test("a yes that comes in after the card is not confirmed along", async (t) => {
  await signIn({ role: "owner" });
  const { chefs: [jo, sam], shift } = await week();
  const first = await makePlacement({ shiftId: shift.id, chefId: jo!.id, status: "accepted" });
  const later = await makePlacement({ shiftId: shift.id, chefId: sam!.id, status: "proposed" });
  const { action } = await askFor(t, "placements.confirm_accepted", { period: "next_week" });
  await db.update(placements).set({ status: "accepted" }).where(eq(placements.id, later.id));
  await decide(action!.id, "approve");
  assert.deepEqual([await statusOf(first.id), await statusOf(later.id)], ["confirmed", "accepted"]);
});

/** Daniel said yes, and Jo and Sam are free. */
async function daniel(status: "confirmed" | "proposed" = "confirmed") {
  const made = await week();
  const chef = await makeChef({ vakniveau: "sous_chef", fullName: "Daniel Pit" });
  return { ...made, chef, placement: await makePlacement({ shiftId: made.shift.id, chefId: chef.id, status }) };
}
const marks = async () => (await db.select().from(chefEvents)).map((e) => [e.chefId, e.eventType, (e.payload as { reason?: string }).reason]);

test("'Daniel is ziek, los het op' is one card: off the shift, counted once, and two others asked", async (t) => {
  for (const name of NEWS) flags[name] = "true";
  await signIn({ role: "owner" });
  const { chef, placement, shift, client, chefs: [jo, sam] } = await daniel();
  const { action } = await askFor(t, "placements.take_off", { placementId: placement.id, reason: "ziek", proposeInstead: [jo!.id, sam!.id] });
  const { card } = action!;
  assert.equal(card.risk, "financial");
  assert.equal(card.lines.find((l) => l.label === "Daarna voorstellen")!.value, "Jo Kok, Sam Pan");
  assert.match(card.lines.find((l) => l.label === "Reden")!.value, /^ziek\. Dit telt mee/);
  for (const to of [chef.email!, jo!.email!, sam!.email!, client.email!]) assert.ok(card.recipients.some((r) => r.includes(to)), to);
  assert.equal(mails.length, 0);

  const done = await decide(action!.id, "approve");
  assert.equal(await statusOf(placement.id), "cancelled");
  assert.deepEqual(await marks(), [[chef.id, "shift_cancelled_by_chef", "ziek"]]);
  const now = await db.select().from(placements).where(eq(placements.shiftId, shift.id));
  assert.deepEqual(now.filter((p) => p.status === "proposed").map((p) => p.chefId).sort(), [jo!.id, sam!.id].sort());
  assert.match(lastWords(done), /De chef is van de dienst\..*Jo Kok: Chef voorgesteld.*Sam Pan: Chef voorgesteld/);
  for (const m of mails) assert.doesNotMatch(m.html, /ziek/i);
});

test("another reason does not count for the chef, and who hears nothing has to be called", async (t) => {
  await signIn({ role: "owner" });
  const { placement } = await daniel();
  const { action } = await askFor(t, "placements.take_off", { placementId: placement.id, reason: "anders" });
  assert.match(action!.card.warning!, /Geen bericht voor Daniel Pit en Hotel Noord: bel zelf\./);
  await decide(action!.id, "approve");
  assert.deepEqual([await statusOf(placement.id), await marks(), mails.length], ["cancelled", [], 0]);
});

test("when the chef is off already by the time somebody approves, nobody is asked instead", async (t) => {
  await signIn({ role: "owner" });
  const { placement, shift, chefs: [jo] } = await daniel();
  const { action } = await askFor(t, "placements.take_off", { placementId: placement.id, reason: "ziek", proposeInstead: [jo!.id] });
  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, placement.id));
  await decide(action!.id, "approve");
  assert.equal(await db.$count(placements, eq(placements.shiftId, shift.id)), 1);
  assert.deepEqual([await marks(), mails.length], [[], 0]);
});

test("somebody who cannot come is no replacement, and an offer that is taken back is no mark for the chef", async (t) => {
  await signIn({ role: "owner" });
  const { placement, shift, chefs: [jo] } = await daniel("proposed");
  await db.insert(chefAvailability).values({ chefId: jo!.id, date: amsterdamCalendarDayUTC(shift.startsAt), available: false });
  const first = await askFor(t, "placements.take_off", { placementId: placement.id, reason: "ziek", proposeInstead: [jo!.id] });
  assert.equal(first.action, undefined);
  assert.match(first.refused(), /Jo Kok kan niet invallen/);
  const second = await askFor(t, "placements.take_off", { placementId: placement.id, reason: "ziek" });
  await decide(second.action!.id, "approve");
  assert.deepEqual([await statusOf(placement.id), await marks()], ["cancelled", []]);
});

test("a yes or a no on the phone is written down, only for who still had to answer", async (t) => {
  await signIn({ role: "owner" });
  const { shift, chefs: [jo, sam] } = await week();
  const joAsked = await makePlacement({ shiftId: shift.id, chefId: jo!.id, status: "proposed" });
  const samAsked = await makePlacement({ shiftId: shift.id, chefId: sam!.id, status: "proposed" });
  for (const [{ id }, answer, status] of [[joAsked, "yes", "accepted"], [samAsked, "no", "rejected"]] as const) {
    const { action } = await askFor(t, "placements.answer", { placementId: id, answer });
    await decide(action!.id, "approve");
    assert.equal(await statusOf(id), status);
  }
  const again = await askFor(t, "placements.answer", { placementId: samAsked.id, answer: "yes" });
  assert.equal(again.action, undefined);
  assert.match(again.refused(), /wacht niet op een antwoord/);
});

/* ----- whole shifts ------------------------------------------------------------------- */

const dayTimes = { startsAt: "2027-01-18T17:00", endsAt: "2027-01-19T01:00" };
const made = async () => (await db.select().from(shifts).orderBy(shifts.startsAt)).map((s) => [s.startsAt.toISOString(), s.endsAt.toISOString(), s.status]);

test("one shift on seven days is one card; a day that is over is left out, and undo takes the others back in silence", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  const dates = ["2027-01-10", "2027-01-18", "2027-01-19", "2027-01-20", "2027-01-21", "2027-01-22", "2027-01-23"];
  const { action } = await askFor(t, "shifts.add", { clientId: client.id, roleNeeded: "sous_chef", ...dayTimes, dates });
  const { card } = action!;
  assert.deepEqual([card.title, card.risk, card.items!.length, card.items!.filter((i) => i.leftOut).map((i) => i.label)], ["Nieuwe diensten bij Hotel Noord", "outbound", 7, ["2027-01-10"]]);
  const done = await decide(action!.id, "approve");
  assert.match(lastWords(done), /6 van 7 gedaan/);
  const rows = await made();
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[0], ["2027-01-18T16:00:00.000Z", "2027-01-19T00:00:00.000Z", "open"], "the end is on the day after");

  const [first] = await db.select().from(shifts).orderBy(shifts.startsAt);
  await makePlacement({ shiftId: first!.id, chefId: (await makeChef()).id, status: "proposed" });
  const back = await undo(button(done));
  assert.match(back.outcome!, /^Ongedaan gemaakt: 5 diensten\. Niet teruggezet: de dienst van maandag 18 januari om 17:00 bij Hotel Noord is daarna veranderd\.$/);
  assert.deepEqual((await made()).map(([, , status]) => status), ["open", ...Array(5).fill("cancelled")]);
  assert.equal(mails.length, 0);
});

test("a rate of its own asks twice, with the rate card next to it; without one the rate card counts", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const input = { clientId: client.id, roleNeeded: "sous_chef", ...dayTimes };
  const { action } = await askFor(t, "shifts.add", { ...input, clientRateCents: 4200 });
  assert.equal(action!.card.risk, "financial");
  const line = (label: string) => action!.card.lines.find((l) => l.label === label)?.value;
  assert.match(line("Tarief klant")!, /42,00 per uur/);
  assert.ok(line("Tariefkaart"));
  await decide(action!.id, "approve");
  assert.equal((await db.select().from(shifts))[0]!.clientRateCents, 4200);
  const plain = await askFor(t, "shifts.add", input);
  assert.equal(plain.action!.card.risk, "outbound");
  assert.equal(plain.action!.card.lines.some((l) => l.label === "Tariefkaart"), false);
  await decide(plain.action!.id, "cancel");
});

test("cancelling a shift names everybody on it, says who has to be called, and asks twice", async (t) => {
  flags.SHIFT_NEWS_CHEF_ENABLED = "true";
  await signIn({ role: "owner" });
  const { placement, shift, chef, chefs: [jo] } = await daniel();
  await makePlacement({ shiftId: shift.id, chefId: jo!.id, status: "proposed" });
  const { action } = await askFor(t, "shifts.cancel", { shiftId: shift.id, reason: "Het feest gaat niet door" });
  const { card } = action!;
  assert.equal(card.risk, "financial");
  assert.match(card.lines.find((l) => l.label === "Chefs")!.value, /Daniel Pit \(bevestigd\), Jo Kok \(/);
  assert.match(card.warning!, /de klant niet\. Geen bericht voor Hotel Noord: bel zelf\./);
  const done = await decide(action!.id, "approve");
  assert.deepEqual([(await db.select().from(shifts))[0]!.status, await statusOf(placement.id)], ["cancelled", "cancelled"]);
  assert.deepEqual(mails.flatMap((m) => m.to).sort(), [chef.email, jo!.email].sort());
  assert.match(lastWords(done), /De dienst is geannuleerd\./);
  const again = await askFor(t, "shifts.cancel", { shiftId: shift.id });
  assert.match(again.refused(), /al geannuleerd/);
});

test("closing an emergency runs at once, and opens again with one click unless there is a new one", async (t) => {
  const me = await signIn({ role: "owner" });
  const { shift } = await week();
  const add = async () => (await db.insert(escalations).values({ shiftId: shift.id, kind: "unassigned_soon", reason: "Nog niemand" }).returning())[0]!;
  const { id } = await add();
  const close = (outcome: string) => [act("escalations.close", { escalationId: id, outcome }), says("Klaar.")];
  planner(t, [...close("solved"), ...close("false_alarm")]);
  const first = await send({ text: "Die spoed is opgelost" });
  assert.deepEqual([first.actions, await listOpenEscalations()], [[], []]);
  assert.equal((await undo(button(first))).outcome, "Ongedaan gemaakt: het afsluiten van het spoedgeval.");
  assert.deepEqual((await listOpenEscalations()).map((e) => [e.id, e.status]), [[id, "open"]]);
  const [row] = await db.select().from(escalations);
  assert.deepEqual([row!.resolvedBy, row!.resolvedAt], [null, null]);

  const second = await send({ text: "Toch loos alarm" });
  assert.equal((await db.select().from(escalations))[0]!.resolvedBy, me.id);
  await add();
  assert.equal((await undo(button(second))).status, 409);
});

test("one chef on one shift: everything that is in the way, and whether a reason would help", async (t) => {
  await signIn({ role: "owner" });
  const { shift, chefs: [jo] } = await week();
  await db.insert(chefAvailability).values({ chefId: jo!.id, date: amsterdamCalendarDayUTC(shift.startsAt), available: false });
  const claude = planner(t, [act("shifts.suggest_chefs", { shiftId: shift.id, chefId: jo!.id }), says("Nee.")]);
  await send({ text: "Kan Jo op die dienst?" });
  assert.match(JSON.stringify(claude.requests[1]!.body.messages.at(-1)), /Jo Kok kan niet: /);
});
