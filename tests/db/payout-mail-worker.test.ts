/** The weekly mail about hours waiting for payroll names the same hours as the payroll page. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { payrollBatches, payrollBatchLines } from "@/lib/db/schema";
import { getPayrollPreview } from "@/lib/domain/payroll";

import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makeJob, makePlacement } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";

useDatabase();
stubModule("dotenv", { config: () => ({}) });

test("hours in a batch and hours of a chef with their own invoice are not in the mail", async (t) => {
  process.env.MAARTEN_EMAIL = "owner@test.invalid";
  const { client, shift } = await makeJob();
  const hoursOf = async (fullName: string, employmentType: "payroll" | "zzp") => {
    const chef = await makeChef({ fullName, employmentType });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    return makeHours({ shiftId: shift.id, placementId: placement.id, chefId: chef.id, clientId: client.id });
  };
  await hoursOf("Wacht Nog", "payroll");
  await hoursOf("Eigen Factuur", "zzp");
  const inBatch = await hoursOf("Al Mee", "payroll");
  const day = new Date("2026-10-01T00:00:00Z");
  const [batch] = await db.insert(payrollBatches).values({ periodStart: day, periodEnd: day }).returning();
  await db
    .insert(payrollBatchLines)
    .values({ batchId: batch!.id, shiftHoursId: inBatch.id, amountCents: 1, clientAmountCents: 1 });

  const done = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  createRequire(join(process.cwd(), "workers/_"))("./payingit-sync");
  assert.equal(await done, 0);

  assert.equal((await getPayrollPreview()).included.length, 1);
  assert.equal(mails.length, 1);
  assert.match(mails[0]!.html, /Wacht Nog/);
  assert.doesNotMatch(mails[0]!.html, /Eigen Factuur|Al Mee/);
});
