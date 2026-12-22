/** A shift is done when everybody who worked it is done. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { shifts } from "@/lib/db/schema";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift } from "../_support/factories";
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

test("the worker that closes shifts follows the same rule", async (t) => {
  const done = await finished(["confirmed", "rejected", "proposed"]);
  const waiting = await finished(["confirmed", "accepted"]);
  const exit = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  // `require`, because stand-ins do not reach modules loaded with `import()`.
  createRequire(join(process.cwd(), "workers/_"))("./complete-placements");
  assert.equal(await exit, 0);
  const statusOf = async (id: string) => (await db.select().from(shifts).where(eq(shifts.id, id)))[0]!.status;
  assert.equal(await statusOf(done), "completed");
  assert.equal(await statusOf(waiting), "filled");
});
