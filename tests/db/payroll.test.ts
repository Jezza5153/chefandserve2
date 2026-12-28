/** Paying chefs through payroll: every hour in one batch, and never a chef who sends an invoice. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import {
  cancelBatchAction,
  createBatchAction,
  markExportedAction,
} from "@/app/(admin)/admin/business/payroll/actions";
import { GET as downloadCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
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
import { createPayrollBatch, parsePayrollPeriod } from "@/lib/domain/payroll";

import { useDatabase } from "../_support/db";
import { makeHours, makeJob, redirectOf, signIn } from "../_support/factories";
import { form, read, show } from "./_hours";

useDatabase();

type EmploymentType = typeof chefs.$inferInsert.employmentType;

/** Approved hours in October (224 euro for the chef) of a chef who is paid this way. */
async function hoursOf(employmentType: EmploymentType, day = 12, v: Partial<typeof shiftHours.$inferInsert> = {}) {
  const startsAt = new Date(Date.UTC(2026, 9, day, 10));
  const job = await makeJob({ shift: { startsAt }, placement: { status: "completed" } });
  await db.update(chefs).set({ employmentType }).where(eq(chefs.id, job.chef.id));
  const hours = await makeHours({
    placementId: job.placement.id,
    shiftId: job.shift.id,
    chefId: job.chef.id,
    clientId: job.client.id,
    startedAt: startsAt,
    ...v,
  });
  return { ...job, hours };
}

const october = parsePayrollPeriod("2026-10-01", "2026-10-31")!;
const period = { periodStart: "2026-10-01", periodEnd: "2026-10-31" };
const page = (query: Record<string, string> = {}) =>
  PayrollPage({ searchParams: Promise.resolve({ van: "2026-10-01", tot: "2026-10-31", ...query }) });
const make = (hoursId: string[] = []) => redirectOf(createBatchAction(form({ ...period, hoursId })));
const batches = () => db.select().from(payrollBatches).orderBy(payrollBatches.createdAt);
const linesOf = async (batchId: string) =>
  (await db.select().from(payrollBatchLines).where(eq(payrollBatchLines.batchId, batchId))).map((l) => l.shiftHoursId);
const statusOf = async (id: string) =>
  (await db.select({ s: shiftHours.status }).from(shiftHours).where(eq(shiftHours.id, id)))[0]!.s;

test("hours go into one batch, not into the next one too", async () => {
  await signIn({ role: "owner" });
  const first = await hoursOf("payroll");
  assert.match(await make(), /ok=created/);
  assert.match(read(await page()), /Gaat mee: 0 diensten/);
  const second = await hoursOf("payroll", 20);
  assert.match(await make(), /ok=created/);
  assert.match(await make(), /error=no-rows/);

  const [a, b, ...more] = await batches();
  assert.equal(more.length, 0);
  assert.deepEqual(await linesOf(a!.id), [first.hours.id]);
  assert.deepEqual(await linesOf(b!.id), [second.hours.id]);
});

test("two batches made at the same moment never share hours", async () => {
  const actor = await signIn({ role: "owner" });
  await hoursOf("payroll", 5);
  await hoursOf("payroll", 12);
  const make = () => createPayrollBatch({ period: october, chosenHoursIds: [], actorUserId: actor.id });
  const results = await Promise.all([make(), make()]);

  assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
  const [batch, ...more] = await batches();
  assert.equal(more.length, 0);
  assert.equal(batch!.rowCount, 2);
  assert.equal(batch!.totalChefCostCents, 44_800);
  assert.equal(batch!.totalClientRevenueCents, 72_000);
  assert.equal(batch!.totalMarginCents, 27_200);
  assert.equal((await linesOf(batch!.id)).length, 2);
});

test("the database refuses the same hours in a second live batch", async () => {
  await signIn({ role: "owner" });
  const { hours } = await hoursOf("payroll");
  await make();
  const [other] = await db
    .insert(payrollBatches)
    .values({ periodStart: october.start, periodEnd: october.end })
    .returning();
  await assert.rejects(
    db.insert(payrollBatchLines).values({
      batchId: other!.id,
      shiftHoursId: hours.id,
      amountCents: 1,
      clientAmountCents: 1,
    }),
    { code: "23505" },
  );
});

test("cancelling a draft frees its hours; its file can no longer be downloaded", async () => {
  await signIn({ role: "owner" });
  const { hours } = await hoursOf("payroll");
  await make();
  const [first] = await batches();
  assert.match(await redirectOf(cancelBatchAction(form({ batchId: first!.id }))), /ok=cancelled/);
  assert.match(read(await page()), /Gaat mee: 1 dienst/);

  const csv = (id: string) => downloadCsv(new Request("https://app.test.invalid"), { params: Promise.resolve({ id }) });
  assert.equal((await csv(first!.id)).status, 409);

  await make();
  const second = (await batches()).at(-1)!;
  assert.notEqual(second.id, first!.id);
  assert.deepEqual(await linesOf(second.id), [hours.id]);
  assert.match(await (await csv(second.id)).text(), new RegExp(hours.id));
  // Marking the cancelled one as exported would book hours that are in the new file.
  assert.match(await redirectOf(markExportedAction(form({ batchId: first!.id }))), /error=stale/);
  assert.equal(await statusOf(hours.id), "admin_approved");
});

test("an exported batch is final and its hours are booked", async () => {
  await signIn({ role: "owner" });
  const { hours } = await hoursOf("payroll");
  await make();
  const [batch] = await batches();
  assert.match(await redirectOf(markExportedAction(form({ batchId: batch!.id }))), /ok=exported/);
  assert.equal(await statusOf(hours.id), "exported");

  assert.match(await redirectOf(cancelBatchAction(form({ batchId: batch!.id }))), /error=stale/);
  assert.match(await redirectOf(markExportedAction(form({ batchId: batch!.id }))), /error=stale/);
  assert.match(await make(), /error=no-rows/);
});

test("a batch with hours that are no longer approved cannot be closed", async () => {
  await signIn({ role: "owner" });
  const gone = await hoursOf("payroll", 5);
  const good = await hoursOf("payroll", 12);
  await make();
  const [batch] = await batches();
  await db.update(shiftHours).set({ status: "void" }).where(eq(shiftHours.id, gone.hours.id));

  assert.match(await redirectOf(markExportedAction(form({ batchId: batch!.id }))), /error=hours-changed/);
  assert.equal((await batches())[0]!.status, "draft");
  assert.equal(await statusOf(good.hours.id), "admin_approved");
  assert.match(read(await page({ error: "hours-changed" })), /Annuleer de batch, maak een nieuwe/);
});

test("chefs who send their own invoice are named, not paid through payroll", async () => {
  await signIn({ role: "owner" });
  const zzp = await hoursOf("zzp", 5);
  const both = await hoursOf("both", 6);
  const payroll = await hoursOf("payroll", 7);
  const unknown = await hoursOf(null, 8);

  const text = read(await page());
  assert.match(text, /Gaat mee: 2 diensten, € 448,00/);
  assert.match(text, new RegExp(`${unknown.chef.fullName} · [^€]*€ 224,00 · dienstverband niet ingevuld`));
  assert.equal(text.match(/dienstverband niet ingevuld/g)!.length, 1);
  assert.match(text, new RegExp(`Kies per dienst.*${both.chef.fullName} ·`));
  assert.match(text, new RegExp(`zzp-chefs\\. Zij sturen zelf een factuur.*${zzp.chef.fullName} ·`));

  // Asking for them by hand does not help either.
  await make([zzp.hours.id]);
  const [batch] = await batches();
  assert.deepEqual((await linesOf(batch!.id)).sort(), [payroll.hours.id, unknown.hours.id].sort());
});

test("a chef who works both ways goes along only for the shifts somebody ticked", async () => {
  await signIn({ role: "owner" });
  const first = await hoursOf("both", 5);
  const second = await hoursOf("both", 6);
  const html = show(await page());
  for (const { hours } of [first, second]) {
    assert.match(html, new RegExp(`<input type="checkbox" name="hoursId" value="${hours.id}"/>`));
  }

  assert.match(await make(), /error=no-rows/);
  assert.match(await make([first.hours.id]), /ok=created/);
  const [batch] = await batches();
  assert.deepEqual(await linesOf(batch!.id), [first.hours.id]);
  assert.match(read(await page()), new RegExp(`Kies per dienst.*${second.chef.fullName} ·`));
});

test("what stands on an invoice of the chef is not for payroll, nor is what was corrected after it", async () => {
  await signIn({ role: "owner" });
  const invoiced = await hoursOf("both", 5);
  const open = await hoursOf("both", 6);
  await db.update(shiftHours).set({ chefId: invoiced.chef.id }).where(eq(shiftHours.id, open.hours.id));
  const [invoice] = await db
    .insert(chefInvoices)
    .values({ chefId: invoiced.chef.id, amountCents: 22_400, status: "approved" })
    .returning();
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: invoice!.id, shiftHoursId: invoiced.hours.id, amountCents: 22_400 });
  await db.insert(shiftHourCorrections).values({
    originalShiftHoursId: invoiced.hours.id, correctionType: "time_change", reason: "Langer gewerkt",
    deltaChefAmountCents: 2_800, deltaClientAmountCents: 4_500, status: "approved",
  });

  const html = show(await page());
  assert.ok(html.includes(open.hours.id));
  assert.ok(!html.includes(invoiced.hours.id));
  assert.match(await make([invoiced.hours.id, open.hours.id]), /ok=created/);
  const [batch] = await batches();
  assert.deepEqual(await linesOf(batch!.id), [open.hours.id]);
  assert.equal(batch!.totalChefCostCents, 22_400);
});

test("the page counts approved hours outside the chosen period", async () => {
  await signIn({ role: "owner" });
  await hoursOf("payroll", 12);
  await hoursOf("payroll", 40); // 9 November
  assert.match(read(await page()), /Buiten deze periode staat nog 1 dienst die in geen batch zit/);
});

test("only approved hours are paid: not what still waits, was sent back or was struck off", async () => {
  await signIn({ role: "owner" });
  const approved = await hoursOf("payroll", 5);
  for (const status of ["draft", "submitted", "client_signed", "admin_rejected", "void", "exported"] as const) {
    await hoursOf("payroll", 6, { status });
  }
  assert.match(read(await page()), /Gaat mee: 1 dienst, € 224,00/);
  await make();
  const [batch] = await batches();
  assert.deepEqual(await linesOf(batch!.id), [approved.hours.id]);
});

test("a period needs two dates that exist, in the right order", async () => {
  await signIn({ role: "owner" });
  await hoursOf("payroll");
  for (const dates of [
    { periodStart: "", periodEnd: "2026-10-31" },
    { periodStart: "2026-10-31", periodEnd: "2026-10-01" },
    { periodStart: "2026-02-30", periodEnd: "2026-10-31" },
    { periodStart: "2026-10-01", periodEnd: "2026-11-31" },
  ]) {
    assert.match(await redirectOf(createBatchAction(form(dates))), /error=missing-dates/);
    const text = read(await page({ van: dates.periodStart, tot: dates.periodEnd }));
    assert.match(text, /Deze periode kan niet: .* Hieronder staat vorige maand\./);
  }
  assert.doesNotMatch(read(await page()), /Deze periode kan niet/);
  assert.doesNotMatch(read(await PayrollPage({ searchParams: Promise.resolve({}) })), /Deze periode kan niet/);
  assert.deepEqual(await batches(), []);
});

test("a surcharge counts for its own hours only, and the file adds its columns after the ones payroll knows", async () => {
  await signIn({ role: "owner" });
  const later = await hoursOf("payroll", 20);
  const plain = await hoursOf("payroll", 12);
  await db.insert(shiftHourSurcharges).values(
    ([["avond", "Avondtoeslag", 1000, 600], ["zondag", "Zondagtoeslag", 500, 0]] as const).map(
      ([ruleCode, label, clientAmountCents, chefAmountCents]) => ({
        shiftHoursId: later.hours.id, ruleCode, label, clientAmountCents, chefAmountCents,
        minutes: 60, clientPctBps: 1250, chefPctBps: 0, baseClientRateCents: 4500, baseChefRateCents: 2800,
      }),
    ),
  );

  const text = read(await page());
  assert.match(text, /Gaat mee: 2 diensten, € 454,00 voor de chefs, waarvan € 6,00 toeslag/);
  assert.match(text, new RegExp(`${later.chef.fullName} · [^€]*€ 230,00, waarvan € 6,00 toeslag · toeslag klant € 15,00`));
  assert.match(text, new RegExp(`${plain.chef.fullName} · [^€]*€ 224,00(?!, waarvan| · toeslag)`));

  await make();
  const [batch] = await batches();
  assert.deepEqual([batch!.totalChefCostCents, batch!.totalClientRevenueCents], [45_400, 73_500]);
  const [claim] = await db
    .insert(chefExpenseClaims)
    .values({ chefId: plain.chef.id, category: "reiskosten", amountCents: 1250, status: "approved" })
    .returning();
  await db.insert(payrollBatchLines).values({
    batchId: batch!.id, expenseClaimId: claim!.id, amountCents: 1250, clientAmountCents: 0,
  });

  const file = await downloadCsv(new Request("https://app.test.invalid"), { params: Promise.resolve({ id: batch!.id }) });
  const [header, ...lines] = (await file.text()).replace("\uFEFF", "").trim().split("\r\n");
  assert.equal(
    header,
    "batch_id;line_id;shift_hours_id;chef_external_id;chef_name;client_external_id;client_name;shift_date;" +
      "started_at;ended_at;break_minutes;worked_minutes;chef_rate_cents;chef_amount_cents;client_rate_cents;" +
      "client_amount_cents;regel_soort;omschrijving;chef_toeslag_cents;client_toeslag_cents;toeslagen",
  );
  // The oldest shift first; a claim has no shift and comes last.
  assert.deepEqual(lines.map((line) => line.split(";").slice(2, 3)[0]), [plain.hours.id, later.hours.id, ""]);
  assert.match(lines[0]!, /;22400;4500;36000;uren;;0;0;$/);
  assert.match(
    lines[1]!,
    /;23000;4500;37500;uren;;600;1500;"Avondtoeslag, 60 min, chef 0%, klant 12,5% \/ Zondagtoeslag, 60 min, chef 0%, klant 12,5%"$/,
  );
  assert.match(lines[2]!, /;1250;;0;declaratie;reiskosten;;;$/);
});
