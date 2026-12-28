/** A shift is done when everybody who worked it is done. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefs, errorLog, notifications, placements, shiftHours, shifts } from "@/lib/db/schema";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, makeUser } from "../_support/factories";
import { stubModule } from "../_support/preload";

useDatabase();
// The worker reads a local settings file when it starts.
stubModule("dotenv", { config: () => ({}) });

type Status = "proposed" | "accepted" | "confirmed" | "completed" | "rejected" | "cancelled" | "draft";
async function finished(statuses: Status[], headcount = 1) {
  const endsAt = new Date(Date.now() - 3 * 3600_000);
  const shift = await makeShift({
    clientId: (await makeClient()).id,
    status: "filled",
    headcount,
    startsAt: new Date(endsAt.getTime() - 8 * 3600_000),
    endsAt,
  });
  for (const status of statuses) {
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status });
  }
  return shift.id;
}

test("a no or an unanswered offer does not keep a finished shift open; a chef who said yes does", async () => {
  assert.equal(await recomputeShiftStatus(await finished(["completed", "rejected", "proposed", "cancelled", "draft"])), "completed");
  assert.notEqual(await recomputeShiftStatus(await finished(["completed", "accepted"])), "completed");
  assert.notEqual(await recomputeShiftStatus(await finished(["rejected"])), "completed");
});

test("a shift for two stays filled while one is done and the other not yet", async () => {
  assert.equal(await recomputeShiftStatus(await finished(["completed", "confirmed"], 2)), "filled");
  assert.equal(await recomputeShiftStatus(await finished(["completed", "completed"], 2)), "completed");
});

/** `runs`: how many start at the same moment. */
async function runWorker(t: TestContext, runs = 1) {
  const load = createRequire(join(process.cwd(), "workers/_"));
  const codes: number[] = [];
  const allDone = new Promise<void>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => codes.push(code) === runs && resolve()) as never);
  });
  for (let i = 0; i < runs; i++) {
    delete load.cache[load.resolve("./complete-placements")];
    // `require`, because stand-ins do not reach modules loaded with `import()`.
    load("./complete-placements");
  }
  await allDone;
  assert.deepEqual(codes, Array(runs).fill(0));
  t.mock.restoreAll();
}

test("the worker that closes shifts follows the same rule", async (t) => {
  const done = await finished(["confirmed", "rejected", "proposed"]);
  const waiting = await finished(["confirmed", "accepted"]);
  await runWorker(t);
  const statusOf = async (id: string) => (await db.select().from(shifts).where(eq(shifts.id, id)))[0]!.status;
  assert.equal(await statusOf(done), "completed");
  assert.equal(await statusOf(waiting), "filled");
});

/* ----- hours for every completed place ------------------------------------- */

const HOUR = 3600_000;
type Place = typeof placements.$inferInsert.status;
/** A shift of eight hours that ended this long ago, with one chef who has a login. */
async function ended(hoursAgo: number, status: Place, shift: Partial<typeof shifts.$inferInsert> = {}) {
  const endsAt = new Date(Date.now() - hoursAgo * HOUR);
  const job = await makeJob({
    shift: { startsAt: new Date(endsAt.getTime() - 8 * HOUR), endsAt, chefRateCents: 2700, clientRateCents: 4400, ...shift },
    placement: { status },
  });
  const user = await makeUser({ kind: "chef" });
  await db.update(chefs).set({ userId: user.id }).where(eq(chefs.id, job.chef.id));
  return { ...job, user };
}
const hoursOf = (placementId: string) => db.select().from(shiftHours).where(eq(shiftHours.placementId, placementId));

test("a completed place without hours gets them at the next run, once", async (t) => {
  const missed = await ended(20 * 24, "completed");
  const own = await ended(20 * 24, "completed");
  await db.update(placements).set({ chefRateCents: 3000 }).where(eq(placements.id, own.placement.id));
  const fresh = await ended(3, "confirmed");
  const voided = await ended(20 * 24, "completed");
  const kept = await makeHours({
    placementId: voided.placement.id, shiftId: voided.shift.id, chefId: voided.chef.id, clientId: voided.client.id,
    status: "void",
  });

  await runWorker(t);
  await runWorker(t);

  for (const [job, chefRateCents] of [[missed, 2700], [own, 3000], [fresh, 2700]] as const) {
    const [row, ...more] = await hoursOf(job.placement.id);
    assert.equal(more.length, 0);
    assert.deepEqual(
      [row!.status, row!.chefId, row!.clientId, row!.shiftId, row!.startedAt, row!.endedAt, row!.breakMinutes, row!.workedMinutes],
      ["draft", job.chef.id, job.client.id, job.shift.id, job.shift.startsAt, job.shift.endsAt, 0, 480],
    );
    assert.deepEqual([row!.chefRateCents, row!.clientRateCents], [chefRateCents, 4400]);
    const written = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "shift_hours.draft_created"), eq(auditLog.resourceId, row!.id)));
    assert.deepEqual(written.map((w) => w.after), [{ placementId: job.placement.id, chefId: job.chef.id, via: "worker" }]);
    assert.equal((await db.select().from(shifts).where(eq(shifts.id, job.shift.id)))[0]!.status, "completed");
  }
  assert.deepEqual(await hoursOf(voided.placement.id), [kept]);
});

test("only a shift of the last two days sends the chef a message", async (t) => {
  process.env.CLOCK_OUT_RECOVERY_ENABLED = "true";
  t.after(() => delete process.env.CLOCK_OUT_RECOVERY_ENABLED);
  const recent = await ended(40, "completed");
  const old = await ended(60, "completed");
  await runWorker(t);
  await runWorker(t);
  assert.equal((await hoursOf(old.placement.id)).length, 1);
  const bells = await db.select().from(notifications);
  assert.deepEqual(bells.map((b) => [b.userId, b.type, b.actionUrl]), [
    [recent.user.id, "hours_ready_to_submit", `/chef/hours/${recent.placement.id}`],
  ]);
});

test("runs that overlap make one row and one message per chef", async (t) => {
  process.env.CLOCK_OUT_RECOVERY_ENABLED = "true";
  t.after(() => delete process.env.CLOCK_OUT_RECOVERY_ENABLED);
  const jobs = [await ended(3, "confirmed"), await ended(3, "completed"), await ended(3, "confirmed")];
  await runWorker(t, 3);
  for (const job of jobs) assert.equal((await hoursOf(job.placement.id)).length, 1);
  assert.deepEqual((await db.select().from(notifications)).map((b) => b.userId).sort(), jobs.map((j) => j.user.id).sort());
});

test("a chef who is no longer on the shift gets no hours", async (t) => {
  const gone = [await ended(5, "cancelled"), await ended(5, "no_show"), await ended(5, "rejected"), await ended(5, "accepted")];
  await runWorker(t);
  for (const job of gone) assert.deepEqual(await hoursOf(job.placement.id), []);
});

test("a cancelled shift, one from long ago and one that is not over get no hours", async (t) => {
  const cancelled = await ended(5, "completed", { status: "cancelled" });
  const stillConfirmed = await ended(5, "confirmed", { status: "cancelled" });
  const longAgo = await ended(61 * 24, "completed");
  const running = await ended(0.5, "completed");
  await runWorker(t);
  for (const job of [cancelled, stillConfirmed, longAgo, running]) assert.deepEqual(await hoursOf(job.placement.id), []);
  // Nobody worked it, so it does not count as worked either.
  const [place] = await db.select().from(placements).where(eq(placements.id, stillConfirmed.placement.id));
  assert.equal(place!.status, "confirmed");

  // One that is closed only now counts, whenever it was.
  const late = await ended(61 * 24, "confirmed");
  await runWorker(t);
  assert.equal((await hoursOf(late.placement.id)).length, 1);
});

test("a shift with an end before its start does not keep the others from getting hours", async (t) => {
  // The database refuses such a shift from migration 0090 on. The worker also runs before that.
  await db.execute(sql`alter table shifts drop constraint shifts_end_after_start`);
  t.after(() => db.execute(sql`alter table shifts add constraint shifts_end_after_start check (ends_at > starts_at) not valid`));
  const wrong = await ended(5, "confirmed", { startsAt: new Date(Date.now() - 4 * HOUR) });
  const good = await ended(5, "confirmed");
  await runWorker(t);
  assert.equal((await hoursOf(good.placement.id)).length, 1);
  assert.deepEqual(await hoursOf(wrong.placement.id), []);
  const errors = await db.select().from(errorLog);
  assert.deepEqual(errors.map((e) => (e.context as { placementId: string }).placementId), [wrong.placement.id]);
  await runWorker(t);
  assert.equal((await db.select().from(errorLog)).length, 1);
});
