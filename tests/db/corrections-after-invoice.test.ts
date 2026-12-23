/**
 * Hours that a chef was paid for on an own invoice and that are corrected after that. The difference is
 * settled once: on the next invoice, or in payroll when the chef sends no invoices any more.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq, ne } from "drizzle-orm";

import type { CorrectionAnswer } from "@/app/(admin)/admin/business/hours/[id]/HoursOpsForms";
import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import { GET as downloadCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
import { db } from "@/lib/db/client";
import { chefInvoiceItems, chefInvoices, chefs, payrollBatches, payrollBatchLines, shiftHours } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { openWorkOf } from "@/lib/domain/chef-invoice-check";
import { decideChefInvoice } from "@/lib/domain/chef-invoices";
import { correctApprovedHours, currentHours } from "@/lib/domain/hours-corrections";
import { cancelPayrollBatch, createPayrollBatch, exportPayrollBatch, getPayrollPreview, parsePayrollPeriod } from "@/lib/domain/payroll";
import { dutchInputValue } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { actionOn, form, makeWorkedJob, read } from "./_hours";
import { whileWaitingFor } from "./_while-waiting";

useDatabase();

type EmploymentType = (typeof chefs.$inferSelect)["employmentType"];
let office: { id: string };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
});

const becomes = (chefId: string, employmentType: EmploymentType) =>
  db.update(chefs).set({ employmentType }).where(eq(chefs.id, chefId));

/** The chef sends an invoice, and the office approves it for everything that is open. */
async function invoice(chefId: string) {
  const [row] = await db.insert(chefInvoices).values({ chefId, amountCents: 1, status: "submitted" }).returning();
  return { id: row!.id, items: (await openWorkOf(chefId)).map(({ key, chefCents }) => ({ key, chefCents })) };
}
const approve = ({ id, items }: Awaited<ReturnType<typeof invoice>>) =>
  decideChefInvoice({ id, decidedBy: office.id, decision: "approved", vatCents: 0, items });

/** Eight hours, 224 euro for the chef, on an approved invoice of that chef. */
async function invoicedHours() {
  const { hours, chef } = await makeWorkedJob();
  await becomes(chef.id, "zzp");
  assert.deepEqual(await approve(await invoice(chef.id)), { ok: true });
  return { hours, chef };
}

/** An hour is 28 euro for the chef. */
async function correct(hoursId: string, hoursMore: number) {
  const now = (await currentHours(hoursId))!;
  const saved = await correctApprovedHours({
    ...now, hoursId, endedAt: new Date(now.endedAt.getTime() + hoursMore * 3_600_000),
    reason: "Andere eindtijd", basedOn: now.lastCorrectionId, actorUserId: office.id,
  });
  assert.ok(saved.ok, JSON.stringify(saved));
}

const november = parsePayrollPeriod("2026-11-01", "2026-11-30")!;
const batch = (ticked: string[] = []) =>
  createPayrollBatch({ period: november, chosenHoursIds: [], chosenCorrectionHoursIds: ticked, actorUserId: office.id });
const inPayroll = async () => (await getPayrollPreview()).corrections.map((c) => c.chefCents);
const forInvoice = async (chefId: string) => (await openWorkOf(chefId)).map((w) => [w.kind, w.chefCents]);
/** Everything the chef got or gets, on invoices and in batches together. */
async function paidTogether() {
  const items = await db.select({ cents: chefInvoiceItems.amountCents }).from(chefInvoiceItems);
  const lines = await db.select({ cents: payrollBatchLines.amountCents }).from(payrollBatchLines).where(ne(payrollBatchLines.status, "void"));
  return [...items, ...lines].reduce((sum, row) => sum + row.cents, 0);
}

test("from invoices to payroll and back: every difference is settled once", async () => {
  const { hours, chef } = await invoicedHours();
  const worth = async () => (await currentHours(hours.id))!.chefCents;
  await correct(hours.id, 1);
  // As long as the chef sends invoices it waits for the next one.
  for (const type of ["zzp", "both"] as const) {
    await becomes(chef.id, type);
    assert.deepEqual([await inPayroll(), await forInvoice(chef.id)], [[], [["correction", 2_800]]], type);
    assert.deepEqual(await batch([hours.id]), { ok: false, reason: "no-rows" });
  }

  await becomes(chef.id, "payroll");
  assert.deepEqual(await inPayroll(), [2_800]);
  const first = await batch();
  assert.ok(first.ok && first.rowCount === 1);
  assert.deepEqual([await inPayroll(), await forInvoice(chef.id), await paidTogether()], [[], [], await worth()]);

  // The batch is cancelled and the chef sends invoices again: the same difference goes there.
  assert.ok((await cancelPayrollBatch({ batchId: first.batchId, actorUserId: office.id })).ok);
  await becomes(chef.id, "zzp");
  assert.deepEqual(await approve(await invoice(chef.id)), { ok: true });
  await becomes(chef.id, "payroll");
  assert.deepEqual([await inPayroll(), await batch(), await paidTogether()], [[], { ok: false, reason: "no-rows" }, await worth()]);

  // Corrected once more, now that the chef is on the payroll for good.
  await correct(hours.id, 0.5);
  const second = await batch();
  assert.ok(second.ok);
  assert.ok((await exportPayrollBatch({ batchId: second.batchId, actorUserId: office.id })).ok);
  assert.equal(await paidTogether(), await worth());
  const [line] = (
    await (await downloadCsv(new Request("https://app.test.invalid"), { params: Promise.resolve({ id: second.batchId }) })).text()
  ).trim().split("\r\n").slice(1);
  assert.match(line!, new RegExp(`${hours.id};.*${chef.fullName};.*;1400;.*;correctie;gewerkt: 9:00 uur wordt 9:30 uur`));

  // The hours themselves stay with the invoice that paid them, so a later change follows that rule again.
  assert.equal((await db.select().from(shiftHours).where(eq(shiftHours.id, hours.id)))[0]!.status, "admin_approved");
  await becomes(chef.id, "zzp");
  await correct(hours.id, -1);
  assert.deepEqual([await inPayroll(), await forInvoice(chef.id)], [[], [["correction", -2_800]]]);
  assert.equal(await paidTogether(), (await worth()) + 2_800);
});

test("too much paid on an invoice waits in payroll for a tick, and never brings the chef below zero", async () => {
  const { hours, chef } = await invoicedHours();
  await correct(hours.id, -1);
  await becomes(chef.id, null);
  assert.deepEqual(await inPayroll(), [-2_800]);
  assert.deepEqual(await batch(), { ok: false, reason: "no-rows" });
  assert.deepEqual(await batch([hours.id]), { ok: false, reason: "below-zero", chefId: chef.id });

  const next = await makeWorkedJob({ workedMinutes: 480 });
  await db.update(shiftHours).set({ chefId: chef.id }).where(eq(shiftHours.id, next.hours.id));
  const made = await createPayrollBatch({
    period: parsePayrollPeriod("2026-10-01", "2026-10-31")!, chosenHoursIds: [], chosenCorrectionHoursIds: [hours.id], actorUserId: office.id,
  });
  assert.ok(made.ok);
  const [row] = await db.select().from(payrollBatches).where(eq(payrollBatches.id, made.batchId));
  assert.equal(row!.totalChefCostCents, 22_400 - 2_800);
  assert.equal(await paidTogether(), 2 * 22_400 - 2_800);
});

test("an invoice that was still waiting and a payroll batch settle a correction once", async () => {
  const { hours, chef } = await invoicedHours();
  await correct(hours.id, 1);
  // Sent in before the chef went on the payroll.
  const waiting = await invoice(chef.id);
  assert.deepEqual(waiting.items, [{ key: `correction:${hours.id}`, chefCents: 2_800 }]);
  await becomes(chef.id, "payroll");
  const { correctionId } = (await getPayrollPreview()).corrections[0]!.lines[0]!;
  const [other] = await db.insert(payrollBatches).values({ periodStart: november.start, periodEnd: november.end }).returning();

  const byPayroll = (tx: TxConn) => tx.insert(payrollBatchLines).values({ batchId: other!.id, correctionId, amountCents: 2_800, clientAmountCents: 0 });
  assert.deepEqual(await whileWaitingFor("shift_hours", byPayroll, () => approve(waiting)), { ok: false, reason: "work-changed" });
  await db.delete(payrollBatchLines);

  const byInvoice = (tx: TxConn) => tx.insert(chefInvoiceItems).values({ chefInvoiceId: waiting.id, correctionId, amountCents: 2_800 });
  assert.deepEqual(await whileWaitingFor("shift_hours", byInvoice, () => batch()), { ok: false, reason: "no-rows" });
  assert.equal(await paidTogether(), 22_400 + 2_800);
});

test("the office reads where the difference goes before it is recorded, and after", async () => {
  const { hours, chef } = await invoicedHours();
  const detail = () => HoursDetailPage({ params: Promise.resolve({ id: hours.id }), searchParams: Promise.resolve({}) });
  const said = async (endedAt: string) => {
    const now = (await currentHours(hours.id))!;
    const answer = (await actionOn(await detail(), "correctHours")(
      null,
      form({
        hoursId: hours.id, basedOn: now.lastCorrectionId ?? "", startedAt: dutchInputValue(now.startedAt), endedAt,
        breakMinutes: "0", chefRateEur: "28,00", clientRateEur: "45,00", step: "preview",
      }),
    )) as CorrectionAnswer;
    assert.equal(answer!.error, null);
    return answer!.preview!.notes[0]!;
  };
  const onNext = /€\s14,00\. Het verschil staat klaar bij de volgende factuur van deze chef\.$/;
  assert.match(await said("2026-10-12T18:30"), onNext);
  await becomes(chef.id, "both");
  assert.match(await said("2026-10-12T18:30"), onNext);
  await becomes(chef.id, "payroll");
  assert.match(await said("2026-10-12T18:30"), /14,00\. Dat gaat mee met de eerstvolgende payroll-batch, want deze chef stuurt nu geen facturen meer\.$/);
  assert.match(await said("2026-10-12T17:30"), /stuurt nu geen facturen meer\. Is er te veel betaald, dan wacht dat bij Payroll tot iemand het aanvinkt\.$/);

  await correct(hours.id, 0.5);
  assert.match(read(await detail()), /Verschil voor de chef .* nog niet in een payroll-batch\..* verschil via Payroll verrekend\./);
  await becomes(chef.id, "both");
  assert.match(read(await detail()), /Verschil voor de chef .* nog niet verrekend, de chef stuurt zelf een factuur\..* verschil met de volgende factuur verrekend\./);
});

test("a correction of a correction: the office reads and gets what both come to", async () => {
  const { hours, chef } = await invoicedHours();
  await becomes(chef.id, "payroll");
  const detail = () => HoursDetailPage({ params: Promise.resolve({ id: hours.id }), searchParams: Promise.resolve({}) });
  const preview = async (fields: Record<string, string>) => {
    const now = (await currentHours(hours.id))!;
    const answer = (await actionOn(await detail(), "correctHours")(
      null,
      form({
        hoursId: hours.id, basedOn: now.lastCorrectionId ?? "", startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00",
        breakMinutes: "0", chefRateEur: "28,00", clientRateEur: "45,00", step: "preview", ...fields,
      }),
    )) as CorrectionAnswer;
    assert.equal(answer!.error, null);
    return answer!.preview!.notes[0]!;
  };
  const waits = /Is er te veel betaald, dan wacht dat bij Payroll tot iemand het aanvinkt\.$/;
  assert.match(await preview({ notWorked: "on" }), /€\s-224,00\. .*/);
  assert.match(await preview({ notWorked: "on" }), waits);
  const now = (await currentHours(hours.id))!;
  const none = await correctApprovedHours({ ...now, hoursId: hours.id, notWorked: true, reason: "No-show", basedOn: null, actorUserId: office.id });
  assert.ok(none.ok);
  assert.deepEqual(await inPayroll(), [-22_400]);

  // There were four hours after all. That is more than none, and still less than the invoice paid.
  assert.match(await preview({ endedAt: "2026-10-12T14:00" }), /€\s112,00\. .*/);
  assert.match(await preview({ endedAt: "2026-10-12T14:00" }), waits);
  await correct(hours.id, -4);
  assert.deepEqual(await inPayroll(), [-11_200]);
  // And with nine hours the chef gets one more than the invoice paid.
  assert.match(await preview({ endedAt: "2026-10-12T19:00" }), /140,00\. Dat gaat mee met de eerstvolgende payroll-batch, /);
  await correct(hours.id, 5);
  assert.deepEqual(await inPayroll(), [2_800]);
  // One cent an hour less, for nine hours.
  assert.match(await preview({ endedAt: "2026-10-12T19:00", chefRateEur: "27,99" }), /-0,09\. Dat gaat mee met de eerstvolgende payroll-batch, /);
  assert.ok((await batch()).ok);
  assert.equal(await paidTogether(), (await currentHours(hours.id))!.chefCents);
});

test("hours that went on an approved invoice while the page was open do not lapse, and the office reads why", async () => {
  const { hours, chef } = await makeWorkedJob();
  await becomes(chef.id, "zzp");
  const page = await HoursDetailPage({ params: Promise.resolve({ id: hours.id }), searchParams: Promise.resolve({}) });
  assert.deepEqual(await approve(await invoice(chef.id)), { ok: true });
  const lapse = () => actionOn(page, "voidHours")(null, form({ hoursId: hours.id, reason: "No-show" }));
  assert.match(String(await lapse()), /^De uren zijn niet vervallen\. .* verschil met de volgende factuur verrekend\.$/);
  await becomes(chef.id, "payroll");
  assert.match(String(await lapse()), /^De uren zijn niet vervallen\. .* verschil via Payroll verrekend\.$/);
  assert.equal((await db.select().from(shiftHours).where(eq(shiftHours.id, hours.id)))[0]!.status, "admin_approved");
});
