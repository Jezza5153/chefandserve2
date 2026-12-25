/** Cancelling a shift: who it takes off, who hears it, and when it is refused. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq, sql } from "drizzle-orm";

import ShiftDetailPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import { stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { auditLog, clientShiftChangeRequests, placements, shiftHours, shifts } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { answerOffer, cancelPlacementByChef } from "@/lib/domain/chef-response";
import { cancelShift, cancelShiftIn } from "@/lib/domain/shift-cancel";
import { createShiftChangeRequest, decideShiftChangeRequest } from "@/lib/domain/shift-change-requests";

import { useDatabase } from "../_support/db";
import { makeHours, redirectOf } from "../_support/factories";
import { mails, mailService, transaction } from "../_support/preload";
import { actionOn, form, read } from "./_hours";
import { crowd, newsSwitches, type Crowd } from "./_shift-crowd";

useDatabase();
afterEach(() => newsSwitches(false));

const openPage = (c: Crowd, query: Record<string, string> = {}) =>
  ShiftDetailPage({ params: Promise.resolve({ id: c.shift.id }), searchParams: Promise.resolve(query) });
const queryOf = (url: string) => Object.fromEntries(new URL(url, "https://x.test").searchParams);

/** Press "Dienst annuleren" and read the page that comes back. */
async function pressCancel(c: Crowd, reason = "") {
  const url = await redirectOf(actionOn(await openPage(c), "cancelShift")(form({ shiftId: c.shift.id, reason })));
  return { url, text: read(await openPage(c, queryOf(url))) };
}
async function askToCancel(c: Crowd): Promise<string> {
  const asked = await createShiftChangeRequest({
    shiftId: c.shift.id,
    clientId: c.client.id,
    requestedBy: c.clientUser.id,
    kind: "cancel",
    reason: "Geen gasten",
    proposedChange: null,
  });
  assert.ok(asked.ok);
  await c.forget();
  return asked.id;
}
const approve = (c: Crowd, requestId: string) =>
  decideShiftChangeRequest({ requestId, decidedBy: c.planner.id, decision: "approved" });
const statusesOf = async (c: Crowd) =>
  Object.fromEntries(
    await Promise.all(Object.entries(c.chefs).map(async ([name, p]) => [name, await c.statusOf(p.placementId)])),
  ) as Record<string, string>;
const shiftStatus = async (c: Crowd) => (await db.select().from(shifts).where(eq(shifts.id, c.shift.id)))[0]!.status;

/** Somebody else is just before you: their work is done when your transaction starts. */
async function rivalFirst<T>(rival: () => Promise<unknown>, mine: () => Promise<T>): Promise<T> {
  const real = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = real;
    await rival();
    return real(fn);
  };
  try {
    return await mine();
  } finally {
    transaction.run = real;
  }
}

const TOLD = ["asked bell", "asked mail", "booked bell", "booked mail", "yes bell", "yes mail"];
const AFTER = { draft: "cancelled", asked: "cancelled", yes: "cancelled", booked: "cancelled", dropped: "cancelled", no: "rejected" };

test("the button and an approved request take the same chefs off, and tell the same three", async () => {
  const byButton = await crowd();
  const { url } = await pressCancel(byButton);
  assert.match(url, /ok=cancelled/);
  assert.deepEqual(await byButton.heard(), TOLD);
  assert.deepEqual(await statusesOf(byButton), AFTER);

  await byButton.forget();
  const byRequest = await crowd({}, byButton);
  assert.ok((await approve(byRequest, await askToCancel(byRequest))).ok);
  // The client reads the outcome of the request.
  assert.deepEqual(await byRequest.heard(), [...TOLD, "client bell", "client mail"].sort());
  assert.deepEqual(await statusesOf(byRequest), AFTER);
  assert.equal(await shiftStatus(byRequest), "cancelled");
});

test("the reason is for the chefs who had said yes, and stays on record", async () => {
  newsSwitches(true);
  const c = await crowd();
  await pressCancel(c, "  Bruiloft gaat niet door  ");
  for (const name of ["yes", "booked"]) assert.match(await c.textFor(name), /Reden: Bruiloft gaat niet door/);
  for (const name of ["asked", "client"]) assert.doesNotMatch(await c.textFor(name), /Bruiloft/);
  const [record] = await db.select().from(auditLog).where(eq(auditLog.action, "shifts.cancelled"));
  assert.deepEqual([record!.userId, record!.after], [c.planner.id, { reason: "Bruiloft gaat niet door" }]);
});

test("two people cancel at the same moment: every chef hears it once", async () => {
  const c = await crowd();
  const cancel = () => cancelShift({ shiftId: c.shift.id, reason: null, actorUserId: c.planner.id });
  assert.deepEqual(await rivalFirst(cancel, cancel), { ok: false, error: "already-cancelled" });
  assert.deepEqual(await c.heard(), TOLD);
});

test("the shift and its chefs are held while it is decided whether it can be cancelled", async () => {
  const c = await crowd();
  await addHours(c);
  const audit = await stampFromRequest({ action: "shifts.cancelled", resource: "shifts", resourceId: c.shift.id });
  const held = sql<boolean>`xmax = pg_current_xact_id()::xid`;
  await withTx(async (tx) => {
    const res = await cancelShiftIn(tx, { shiftId: c.shift.id, reason: null, audit });
    assert.deepEqual(res, { ok: false, error: "has-hours" });
    assert.deepEqual(await tx.select({ held }).from(shifts), [{ held: true }]);
    assert.ok((await tx.select({ held }).from(placements)).every((row) => row.held));
  });
});

test("a chef and the office cancel at the same moment: the chef hears of the office, nobody hears it twice", async () => {
  const c = await crowd();
  const office = () => cancelShift({ shiftId: c.shift.id, reason: null, actorUserId: c.planner.id });
  const chef = () =>
    cancelPlacementByChef({
      chefUserId: c.chefs.booked.userId,
      placementId: c.chefs.booked.placementId,
      cancelReason: "ziek",
      explanation: "Griep sinds vannacht",
    });
  assert.deepEqual(await rivalFirst(office, chef), { ok: false, error: "stale" });
  assert.deepEqual(await c.heard(), TOLD);
});

test("a chef says yes to a shift that was cancelled a moment ago: it stays cancelled, and the office hears no yes", async () => {
  const c = await crowd();
  const office = () => cancelShift({ shiftId: c.shift.id, reason: null, actorUserId: c.planner.id });
  const yes = () =>
    answerOffer({ chefUserId: c.chefs.asked.userId, placementId: c.chefs.asked.placementId, answer: "accepted" });
  assert.deepEqual(await rivalFirst(office, yes), { ok: false, error: "stale" });
  assert.equal(await c.statusOf(c.chefs.asked.placementId), "cancelled");
  assert.deepEqual(await c.heard(), TOLD);
});

test("the button first, then the request: the client gets the answer, the chefs hear nothing new", async () => {
  const c = await crowd();
  const requestId = await askToCancel(c);
  await pressCancel(c);
  await c.forget();
  assert.ok((await approve(c, requestId)).ok);
  assert.deepEqual(await c.heard(), ["client bell", "client mail"]);
});

test("a finished shift, or one somebody worked on, is not cancelled, and the page says what to do", async () => {
  const cases: [string, (c: Crowd) => Promise<unknown>, RegExp][] = [
    ["finished", (c) => db.update(shifts).set({ status: "completed" }).where(eq(shifts.id, c.shift.id)), /is afgerond en kan niet meer.*uren vervallen/],
    ["hours", (c) => addHours(c), /er staan al uren op deze dienst.*Zet eerst de uren recht.*uren vervallen/],
    ["a chef who is done", (c) => db.update(placements).set({ status: "completed" }).where(eq(placements.id, c.chefs.booked.placementId)), /er staan al uren op deze dienst/],
  ];
  let c: Crowd | undefined;
  for (const [what, prepare, sentence] of cases) {
    c = await crowd({}, c);
    // The page was still open when it happened.
    const press = actionOn(await openPage(c), "cancelShift");
    await prepare(c);
    const before = await statusesOf(c);
    const url = await redirectOf(press(form({ shiftId: c.shift.id, reason: "" })));
    assert.match(url, /err=cancel-/, what);
    assert.match(read(await openPage(c, queryOf(url))), sentence, what);
    assert.deepEqual(await statusesOf(c), before, what);
    assert.notEqual(await shiftStatus(c), "cancelled", what);
    assert.deepEqual(await c.heard(), [], what);
    await c.forget();
  }
});

const addHours = (c: Crowd, status: typeof shiftHours.$inferInsert.status = "draft") =>
  makeHours({
    placementId: c.chefs.booked.placementId,
    shiftId: c.shift.id,
    chefId: c.chefs.booked.chef.id,
    clientId: c.client.id,
    status,
  });

test("hours that were made void do not stand in the way", async () => {
  const c = await crowd();
  await addHours(c, "void");
  await db.update(placements).set({ status: "completed" }).where(eq(placements.id, c.chefs.booked.placementId));
  assert.ok((await cancelShift({ shiftId: c.shift.id, reason: null, actorUserId: c.planner.id })).ok);
  // Whoever was done is done: there is nothing to cancel for that chef.
  assert.deepEqual(await c.heard(), TOLD.filter((line) => !line.startsWith("booked")));
});

test("a request for a shift with hours stays open, and the client hears nothing", async () => {
  const c = await crowd();
  const requestId = await askToCancel(c);
  await addHours(c);
  assert.deepEqual(await approve(c, requestId), { ok: false, error: "started" });
  assert.equal((await db.select().from(clientShiftChangeRequests))[0]!.status, "pending");
  assert.notEqual(await shiftStatus(c), "cancelled");
  assert.deepEqual(await c.heard(), []);
});

test("two people approve one request at the same moment: one cancellation, one answer", async () => {
  const c = await crowd();
  const requestId = await askToCancel(c);
  const second = await rivalFirst(() => approve(c, requestId), () => approve(c, requestId));
  assert.deepEqual(second, { ok: false, error: "wrong_status" });
  assert.deepEqual(await c.heard(), [...TOLD, "client bell", "client mail"].sort());
});

test("a mail that is refused leaves the shift cancelled, and the page names who does not know it", async () => {
  const c = await crowd();
  mailService.refuse = "limit";
  const { url, text } = await pressCancel(c);
  assert.equal(await shiftStatus(c), "cancelled");
  assert.match(text, /Dienst geannuleerd\. Geen bericht gestuurd aan /);
  for (const name of ["asked", "yes", "booked"]) assert.ok(text.includes(`${name} Chef (het bericht is niet verstuurd)`), name);
  assert.ok(text.includes(`${c.client.companyName} (krijgt hiervan geen automatisch bericht)`));
  for (const name of ["draft", "dropped", "no"]) assert.ok(!text.includes(`${name} Chef (`), name);
  assert.ok(!decodeURIComponent(url).includes("Chef"), "no names in the address");
});

test("when everybody was told, the page says so", async () => {
  newsSwitches(true);
  const c = await crowd();
  const { text } = await pressCancel(c);
  assert.match(text, /Dienst geannuleerd\. Bericht gestuurd aan [^.]+\. /);
  assert.doesNotMatch(text, /Geen bericht gestuurd/);
});

test("the page only believes the address about people of this shift", async () => {
  const c = await crowd();
  const other = await crowd({}, c);
  const text = read(
    await openPage(c, { ok: "cancelled", told: `${other.chefs.yes.placementId} <b>x</b>`, missed: `${c.client.id}.zomaar x.failed` }),
  );
  assert.match(text, /Dienst geannuleerd\./);
  assert.doesNotMatch(text, /ericht gestuurd aan|zomaar/);
});

test("the office cancels a shift that has begun when nobody has hours; a request no longer can", async () => {
  const c = await crowd();
  const requestId = await askToCancel(c);
  const startsAt = new Date(Date.now() - 3600_000);
  await db.update(shifts).set({ startsAt }).where(eq(shifts.id, c.shift.id));
  assert.deepEqual(await approve(c, requestId), { ok: false, error: "started" });
  assert.ok((await cancelShift({ shiftId: c.shift.id, reason: null, actorUserId: c.planner.id })).ok);
  assert.equal(mails.length, 3);
});

test("cancelling keeps the moment and the planned times, for the costs", async () => {
  const c = await crowd();
  await pressCancel(c);
  const [row] = await db.select().from(shifts).where(eq(shifts.id, c.shift.id));
  assert.ok(row!.cancelledAt);
  assert.deepEqual([row!.startsAt, row!.endsAt], [c.shift.startsAt, c.shift.endsAt]);
  assert.equal(await db.$count(shiftHours), 0);
});
