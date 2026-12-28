/** The weekly mail about hours waiting for payroll names the same hours as the payroll page. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import PayrollPage from "@/app/(admin)/admin/business/payroll/page";
import { db } from "@/lib/db/client";
import {
  chefExpenseClaims,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  payrollBatches,
  payrollBatchLines,
  shiftHourCorrections,
  shiftHours,
  shiftHourSurcharges,
} from "@/lib/db/schema";
import { getPayrollPreview } from "@/lib/domain/payroll";
import { formatEuro } from "@/lib/hours-labels";

import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makeJob, makePlacement, signIn } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";
import { read, textOf } from "./_hours";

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

const correction = (hoursId: string, chef: number, newChefSurchargeCents = 0) =>
  db.insert(shiftHourCorrections).values({
    originalShiftHoursId: hoursId, correctionType: "time_change", reason: "Eerder klaar", status: "approved",
    deltaChefAmountCents: chef, deltaClientAmountCents: chef, newChefSurchargeCents,
  });
const claim = (chefId: string, amountCents: number, v: Partial<typeof chefExpenseClaims.$inferInsert> = {}) =>
  db.insert(chefExpenseClaims).values({ chefId, category: "parkeren", amountCents, status: "approved", ...v });

test("corrections and claims are in the mail as on the payroll page", async (t) => {
  const hoursOf = await crew();
  const open = await hoursOf("Nog Open", "payroll");
  await correction(open.id, -1400);
  const paidLess = await hoursOf("Te Veel", "payroll", { status: "exported" });
  await correction(paidLess.id, -2000);
  await correction(paidLess.id, 500);
  const paidMore = await hoursOf("Te Weinig", "payroll", { status: "exported" });
  await correction(paidMore.id, 700);
  const own = await hoursOf("Eigen Factuur", "zzp");
  await correction(own.id, 900);
  await claim(open.chefId, 1250);
  await claim(paidMore.chefId, 800);
  await claim(own.chefId, 9900);
  await claim(open.chefId, 9900, { settledOutsideAt: new Date() });
  await claim(open.chefId, 9900, { status: "pending" });

  const preview = await getPayrollPreview();
  assert.deepEqual(preview.included.map((h) => h.chefCents), [21_000]);
  assert.deepEqual(preview.corrections.map((c) => c.chefCents).sort((a, b) => a - b), [-1500, 700]);
  assert.equal(preview.claims.filter((c) => !c.ownInvoice).reduce((sum, c) => sum + c.chefCents, 0), 2050);

  const mail = await sendTheMail(t);
  assert.match(mail, /Samen € 210,00 voor de chefs\./);
  assert.match(mail, /al in een batch zitten of op een factuur van de chef staan: € 7,00 erbij voor de chefs/);
  assert.match(mail, /Te veel betaald volgens een correctie: € 15,00\. Dat wacht tot iemand het aanvinkt/);
  assert.match(mail, /2 goedgekeurde declaraties, samen € 20,50, wachten tot iemand ze aanvinkt/);
});

test("a claim alone is reason enough for the mail", async (t) => {
  process.env.MAARTEN_EMAIL = "owner@test.invalid";
  await claim((await makeChef()).id, 1250);
  assert.match(await sendTheMail(t), /1 goedgekeurde declaratie, samen € 12,50, wacht tot iemand hem aanvinkt/);
});

test("hours on an invoice of a chef who sends none any more: the page and the mail have the same difference", async (t) => {
  const hoursOf = await crew();
  const invoiced = async (name: string, now: EmploymentType | null, ...cents: number[]) => {
    const hours = await hoursOf(name, "zzp");
    const [invoice] = await db.insert(chefInvoices).values({ chefId: hours.chefId, amountCents: 22_400, status: "approved" }).returning();
    await db.insert(chefInvoiceItems).values({ chefInvoiceId: invoice!.id, shiftHoursId: hours.id, amountCents: 22_400 });
    for (const amount of cents) await correction(hours.id, amount);
    await db.update(chefs).set({ employmentType: now }).where(eq(chefs.id, hours.chefId));
    return { hours, invoice: invoice! };
  };
  await invoiced("Nu In Loondienst", "payroll", 1_400);
  await invoiced("Geen Type Meer", null, 250);
  await invoiced("Kreeg Te Veel", "payroll", -900, 200);
  await invoiced("Weer Gelijk", "payroll", -100, 100);
  // These two send invoices, so the difference waits for the next one.
  await invoiced("Nog Zzp", "zzp", 5_000);
  await invoiced("Werkt Beide Kanten", "both", 5_000);
  // Settled on a later invoice already.
  const settled = await invoiced("Al Verrekend", "payroll", 5_000);
  const [paid] = await db.select().from(shiftHourCorrections).where(eq(shiftHourCorrections.originalShiftHoursId, settled.hours.id));
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: settled.invoice.id, correctionId: paid!.id, amountCents: 5_000 });
  const inBatch = await hoursOf("Al Mee", "payroll", { status: "exported" });
  await correction(inBatch.id, 300);

  await signIn({ role: "owner" });
  const page = read(await PayrollPage({ searchParams: Promise.resolve({}) }));
  assert.match(page, /3 correcties van uren die al in een batch zitten of op een factuur van de chef staan\. Er komt € 19,50 bij\./);
  assert.match(page, /Nu In Loondienst · .* € 14,00 · uren staan op een factuur van de chef, die nu geen facturen meer stuurt · Eerder klaar/);
  assert.match(page, /Te veel betaald .*Kreeg Te Veel · .* · € -7,00/);
  assert.doesNotMatch(page, /Nog Zzp|Werkt Beide Kanten|Al Verrekend|Weer Gelijk/);

  const mail = await sendTheMail(t);
  assert.match(mail, /op een factuur van de chef staan: € 19,50 erbij voor de chefs/);
  assert.match(mail, /Te veel betaald volgens een correctie: € 7,00\./);
  assert.match(mail, /^.* 0 goedgekeurde uren-regels wachten/);
});
