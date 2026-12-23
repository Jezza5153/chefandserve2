/** Concepts on the planning board: an older answer survives them, and what the assistant did goes back with one click. */
import assert from "node:assert/strict";
import { beforeEach, mock, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { withTx } from "@/lib/db/tx";
import { auditLog, placements, users } from "@/lib/db/schema";
import { draftPlacement, proposePlacement } from "@/lib/domain/matching";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { autofillWeek } from "@/lib/domain/roster-autofill";
import { clearDraftsForPeriod, publishDraftsForPeriod, removeDraftPlacement } from "@/lib/domain/roster-publish";
import { cancelShiftAndPlacements } from "@/lib/domain/shift-status";
import { addDaysToKey, parseDutchDateTime } from "@/lib/dutch-time";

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
