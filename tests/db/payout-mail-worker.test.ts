/** The weekly mail about hours waiting for payroll names the same hours as the payroll page. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { db } from "@/lib/db/client";
import { payrollBatches, payrollBatchLines, shiftHours, shiftHourSurcharges } from "@/lib/db/schema";
import { getPayrollPreview } from "@/lib/domain/payroll";
import { formatEuro } from "@/lib/hours-labels";

import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makeJob, makePlacement } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";
import { textOf } from "./_hours";

useDatabase();
stubModule("dotenv", { config: () => ({}) });

type EmploymentType = "payroll" | "zzp" | "both";
/** Approved hours of a few chefs on one shift. */
async function crew() {
  process.env.MAARTEN_EMAIL = "owner@test.invalid";
  const { client, shift } = await makeJob();
  return async (fullName: string, employmentType: EmploymentType, v: Partial<typeof shiftHours.$inferInsert> = {}) => {
    const chef = await makeChef({ fullName, employmentType });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    return makeHours({ shiftId: shift.id, placementId: placement.id, chefId: chef.id, clientId: client.id, ...v });
  };
}

async function sendTheMail(t: TestContext) {
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve("./payingit-sync")];
  const done = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  load("./payingit-sync");
  assert.equal(await done, 0);
  assert.equal(mails.length, 1);
  return textOf(mails[0]!.html);
}

test("hours in a batch and hours of a chef with their own invoice are not in the mail", async (t) => {
  const hoursOf = await crew();
  await hoursOf("Wacht Nog", "payroll");
  await hoursOf("Eigen Factuur", "zzp");
  const inBatch = await hoursOf("Al Mee", "payroll");
  const day = new Date("2026-10-01T00:00:00Z");
  const [batch] = await db.insert(payrollBatches).values({ periodStart: day, periodEnd: day }).returning();
  await db
    .insert(payrollBatchLines)
    .values({ batchId: batch!.id, shiftHoursId: inBatch.id, amountCents: 1, clientAmountCents: 1 });

  const mail = await sendTheMail(t);
  assert.equal((await getPayrollPreview()).included.length, 1);
  assert.match(mail, /Wacht Nog/);
  assert.doesNotMatch(mail, /Eigen Factuur|Al Mee/);
});

test("the mail names the same amount as the payroll page, surcharges included", async (t) => {
  const hoursOf = await crew();
  // 6:40 and 7:10 at rates that do not come out in whole cents: each shift is rounded by itself.
  const first = await hoursOf("Chef Een", "payroll", { workedMinutes: 400, chefRateCents: 2733 });
  await hoursOf("Chef Twee", "both", { workedMinutes: 430, chefRateCents: 2741 });
  const own = await hoursOf("Chef Drie", "zzp");
  for (const hours of [first, own]) {
    await db.insert(shiftHourSurcharges).values({
      shiftHoursId: hours.id, ruleCode: "nacht", label: "Nachttoeslag", minutes: 113, clientPctBps: 5000, chefPctBps: 5000,
      baseClientRateCents: 4500, baseChefRateCents: 2800, clientAmountCents: 4238, chefAmountCents: 2637,
    });
  }

  const { included, toChoose } = await getPayrollPreview();
  const cents = [...included, ...toChoose].reduce((sum, h) => sum + h.chefCents, 0);
  assert.equal(cents, 18_220 + 2637 + 19_644);
  const total = formatEuro(cents).replace(/\s/, " ");
  assert.ok((await sendTheMail(t)).includes(`Samen ${total} voor de chefs, waarvan € 26,37 toeslag.`));
});
