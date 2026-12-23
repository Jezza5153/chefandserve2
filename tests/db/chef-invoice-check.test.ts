/** An invoice of a zzp chef next to the work it is for: paid once, and never more without a reason. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { and, eq, sql } from "drizzle-orm";
import { createElement } from "react";

import { batchAanmaken, batchAnnuleren } from "@/app/(admin)/admin/business/betalingen/actions";
import { decideAction } from "@/app/(admin)/admin/business/chef-invoices/actions";
import { Sums } from "@/app/(admin)/admin/business/chef-invoices/[id]/ApproveForm";
import ChefInvoicePage from "@/app/(admin)/admin/business/chef-invoices/[id]/page";
import ChefInvoicesPage from "@/app/(admin)/admin/business/chef-invoices/page";
import FacturenPage from "@/app/(chef)/chef/facturen/page";
import { nextBankDay } from "@/lib/bank-days";
import { encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import {
  auditLog,
  betaalbatches,
  betaalbatchRegels,
  chefExpenseClaims,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  notifications,
  payrollBatches,
  payrollBatchLines,
  shiftHours,
  shiftHourSurcharges,
  shifts,
  userPermissions,
} from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { openWorkOf, type OpenWork } from "@/lib/domain/chef-invoice-check";
import { createChefInvoice, decideChefInvoice, listChefInvoices, submitChefInvoice } from "@/lib/domain/chef-invoices";
import { correctApprovedHours, currentHours } from "@/lib/domain/hours-corrections";
import { createPayrollBatch, parsePayrollPeriod } from "@/lib/domain/payroll";
import { addDaysToKey, amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { login, transaction } from "../_support/preload";
import { actionOn, form, read, show } from "./_hours";
import { whileWaitingFor } from "./_while-waiting";

useDatabase();

type Chef = typeof chefs.$inferSelect;
let office: Awaited<ReturnType<typeof signIn>>;
beforeEach(async () => {
  office = await signIn({ role: "owner" });
});
const loginAs = (user: { id: string; kind: string; roles: string[] }) => {
  const session = login.session as { user: object };
  login.session = { ...session, user: { ...session.user, ...user } };
};
const asOffice = () => loginAs({ id: office.id, kind: "internal", roles: ["owner"] });
const asChef = (chef: Chef) => loginAs({ id: chef.userId!, kind: "chef", roles: [] });
const facturen = () => FacturenPage({ searchParams: Promise.resolve({}) });

async function zzpChef(employmentType: Chef["employmentType"] = "zzp") {
  const user = await makeUser({ kind: "chef" });
  return makeChef({ userId: user.id, employmentType, ibanEncrypted: await encryptPii("NL91ABNA0417164300") });
}

/** Approved hours from 10:00 to 18:00 at € 28, so € 224 without the surcharge. */
async function worked(chef: Chef, day = "2026-10-12", surchargeCents = 0) {
  const client = await makeClient();
  const startsAt = parseDutchDateTime(day, "10:00")!;
  const shift = await makeShift({ clientId: client.id, startsAt, status: "completed" });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
  const hours = await makeHours({
    placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, startedAt: startsAt,
  });
  if (surchargeCents > 0) {
    await db.insert(shiftHourSurcharges).values({
      shiftHoursId: hours.id, ruleCode: "nacht", label: "Nachttoeslag", minutes: 120,
      chefAmountCents: surchargeCents, clientAmountCents: 9_999,
      clientPctBps: 5000, chefPctBps: 2500, baseClientRateCents: 4500, baseChefRateCents: 2800,
    });
  }
  return { client, shift, hours };
}

const claimFor = async (chef: Chef, v: Partial<typeof chefExpenseClaims.$inferInsert> = {}) =>
  (
    await db
      .insert(chefExpenseClaims)
      .values({ chefId: chef.id, category: "parkeren", amountCents: 1250, status: "approved", ...v })
      .returning()
  )[0]!;

const sent = async (chef: Chef, v: Partial<typeof chefInvoices.$inferInsert> = {}) =>
  (
    await db
      .insert(chefInvoices)
      .values({ chefId: chef.id, amountCents: 22_400, status: "submitted", submittedAt: new Date(), ...v })
      .returning()
  )[0]!;
const invoiceOf = async (id: string) => (await db.select().from(chefInvoices).where(eq(chefInvoices.id, id)))[0]!;
const itemsOf = (id: string) => db.select().from(chefInvoiceItems).where(eq(chefInvoiceItems.chefInvoiceId, id));

/** An hour shorter: € 28 less for the chef. */
async function shorten(hoursId: string) {
  const now = (await currentHours(hoursId))!;
  const saved = await correctApprovedHours({
    hoursId,
    startedAt: now.startedAt,
    endedAt: new Date(now.endedAt.getTime() - 3_600_000),
    breakMinutes: now.breakMinutes,
    chefRateCents: now.chefRateCents,
    clientRateCents: now.clientRateCents,
    reason: "Eerder klaar",
    basedOn: now.lastCorrectionId,
    actorUserId: office.id,
  });
  assert.ok(saved.ok, JSON.stringify(saved));
}

const page = (id: string) => ChefInvoicePage({ params: Promise.resolve({ id }) });
/** The tick boxes of the page: what they send, and whether they are on. */
const boxes = (html: string) =>
  [...html.matchAll(/<input[^>]*name="work"[^>]*>/g)].map(([box]) => ({
    value: /value="([^"]*)"/.exec(box)![1]!,
    on: /checked/.test(box),
  }));
const tickedOn = (html: string) => boxes(html).filter((b) => b.on).map((b) => b.value);

/** Press the button on the page: where it leads, or the sentence that comes back. */
async function press(shown: unknown, fields: Record<string, string | string[]>): Promise<string> {
  let answer: unknown;
  const to = await redirectOf(
    (async () => {
      answer = await actionOn(shown, "approveAction")(null, form(fields));
    })(),
  ).catch(() => null);
  return to ?? String(answer);
}
/** Approve with what is ticked when the page opens. */
async function approve(id: string, fields: Record<string, string | string[]> = {}, shown?: unknown) {
  const open = shown ?? (await page(id));
  return press(open, { id, work: tickedOn(show(open)), vatEur: "0", ...fields });
}
const DONE = "/admin/business/chef-invoices?ok=approved";

const october = parsePayrollPeriod("2026-10-01", "2026-10-31")!;
const payrollBatch = (hoursIds: string[], claimIds: string[] = []) =>
  createPayrollBatch({ period: october, chosenHoursIds: hoursIds, chosenClaimIds: claimIds, actorUserId: office.id });
const paidByPayroll = async (hoursId: string) =>
  (await db.select().from(payrollBatchLines).where(eq(payrollBatchLines.shiftHoursId, hoursId))).filter((l) => l.status !== "void").length;

/** Somebody else is just ahead: `rival` is done when the next transaction begins. */
async function rivalFirst<T>(rival: () => Promise<unknown>, action: () => Promise<T>): Promise<T> {
  const run = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = run;
    await rival();
    return run(fn);
  };
  try {
    return await action();
  } finally {
    transaction.run = run;
  }
}

test("beside an invoice stands the approved work of that chef that nobody paid yet, each part once", async () => {
  const chef = await zzpChef();
  const night = await worked(chef, "2026-10-12", 1_237);
  const shorter = await worked(chef, "2026-10-14");
  await shorten(shorter.hours.id);
  const later = await worked(chef, "2026-11-02");
  const claim = await claimFor(chef, { shiftId: night.shift.id, clientId: night.client.id, description: "Garage", sellAmountCents: 7_777 });
  // Not open, not approved, or not of this chef.
  await claimFor(chef, { amountCents: 333, status: "pending" });
  await claimFor(chef, { amountCents: 444, settledOutsideAt: new Date() });
  const other = await zzpChef();
  await claimFor(other, { amountCents: 555 });
  const theirs = await worked(other, "2026-10-13");
  assert.equal(await approve((await sent(other)).id, { work: `hours:${theirs.hours.id}=22400` }), DONE);
  await shorten(theirs.hours.id);
  await worked(other, "2026-10-15");
  const byPayroll = await worked(chef, "2026-10-16");
  const [batch] = await db.insert(payrollBatches).values({ periodStart: october.start, periodEnd: october.end }).returning();
  await db.insert(payrollBatchLines).values({ batchId: batch!.id, shiftHoursId: byPayroll.hours.id, amountCents: 22_400, clientAmountCents: 0 });

  const invoice = await sent(chef, { periodFrom: "2026-10-01", periodTo: "2026-10-31" });
  const shown = await page(invoice.id);
  assert.deepEqual(boxes(show(shown)), [
    { value: `claim:${claim.id}=1250`, on: true },
    { value: `hours:${night.hours.id}=23637`, on: true },
    { value: `hours:${shorter.hours.id}=19600`, on: true },
    { value: `hours:${later.hours.id}=22400`, on: false },
  ]);
  const text = read(shown);
  assert.match(text, new RegExp(`ma 12 okt 2026 · ${night.client.companyName} 8 uur à € 28,00 · toeslag € 12,37 € 236,37`));
  assert.match(text, /8 uur à € 28,00 · correctie € -28,00 \(Eerder klaar\) € 196,00/);
  assert.match(text, /Declaratie · parkeerkosten · Garage € 12,50/);
  assert.match(text, /Verwacht voor het aangevinkte werk € 444,87/);
  assert.doesNotMatch(text, /77,77|99,99/, "what the client pays is not on this page");
});

test("without a period everything is ticked, and one edge of a period is enough", async () => {
  const chef = await zzpChef();
  const early = await worked(chef, "2026-10-12");
  const late = await worked(chef, "2026-10-13");
  const ticked = async (v: Partial<typeof chefInvoices.$inferInsert>) =>
    tickedOn(show(await page((await sent(chef, v)).id))).map((value) => value.split("=")[0]);
  const both = [`hours:${early.hours.id}`, `hours:${late.hours.id}`];
  assert.deepEqual(await ticked({}), both);
  assert.deepEqual(await ticked({ periodFrom: "2026-10-13" }), [both[1]]);
  assert.deepEqual(await ticked({ periodTo: "2026-10-12" }), [both[0]]);

  const backwards = { periodFrom: "2026-10-31", periodTo: "2026-10-01" };
  assert.deepEqual(await ticked(backwards), both);
  await db.update(shiftHours).set({ status: "submitted" }).where(eq(shiftHours.id, late.hours.id));
  const text = read(await page((await sent(chef, backwards)).id));
  assert.match(text, /eindigt voor het begin, dus alles is aangevinkt/);
  assert.match(text, /Nog niet goedgekeurd zijn de uren van di 13 okt 2026/);
});

test("a shift that starts just after midnight counts for its Dutch day", async () => {
  const chef = await zzpChef();
  const { shift, hours } = await worked(chef, "2026-10-12");
  await db.update(shifts).set({ startsAt: parseDutchDateTime("2026-11-01", "00:30")! }).where(eq(shifts.id, shift.id));
  const html = show(await page((await sent(chef, { periodFrom: "2026-11-01", periodTo: "2026-11-30" })).id));
  assert.deepEqual(tickedOn(html), [`hours:${hours.id}=22400`]);
});

test("more than expected needs a written reason, and the bank pays the invoice", async () => {
  const chef = await zzpChef();
  const { hours } = await worked(chef, "2026-10-12", 1_237);
  const invoice = await sent(chef, { amountCents: 29_040, reference: "2026-7" });
  const refused = await approve(invoice.id, { vatEur: "50,40" });
  assert.match(refused, /de factuur is hoger dan het aangevinkte werk/);
  assert.match(await approve(invoice.id, { vatEur: "50,40", approvalReason: " ok " }), /hoger dan het aangevinkte werk/);
  assert.equal((await invoiceOf(invoice.id)).status, "submitted");
  assert.deepEqual(await itemsOf(invoice.id), []);
  assert.deepEqual(await db.select().from(notifications).where(eq(notifications.userId, chef.userId!)), []);

  const reason = "Een uur langer gebleven, afgesproken per telefoon";
  assert.equal(await approve(invoice.id, { vatEur: "50,40", approvalReason: reason }), DONE);
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "chef_invoice.approved"));
  assert.deepEqual(
    [log!.userId, log!.resourceId, log!.after],
    [office.id, invoice.id, { decision: "approved", vatCents: 5_040, netCents: 24_000, expectedCents: 23_637, parts: 1, aboveExpected: true }],
  );
  const after = await invoiceOf(invoice.id);
  assert.deepEqual(
    [after.status, after.vatCents, after.expectedCents, after.approvalReason, after.decidedBy, after.decisionNote],
    ["approved", 5_040, 23_637, reason, office.id, null],
  );
  assert.deepEqual((await itemsOf(invoice.id)).map((i) => [i.shiftHoursId, i.amountCents]), [[hours.id, 23_637]]);

  const decided = read(await page(invoice.id));
  assert.match(decided, /Factuur zonder btw \(btw is 21%\) € 240,00 Verwacht voor het aangevinkte werk € 236,37 Verschil \+€ 3,63/);
  assert.ok(decided.includes(reason));
  assert.match(decided, new RegExp(`goedgekeurd op .* door ${office.name}`));
  assert.match(read(await ChefInvoicesPage({ searchParams: Promise.resolve({ ok: "approved" }) })), /Factuur goedgekeurd/);

  const payDay = nextBankDay(addDaysToKey(amsterdamDayKey(new Date()), 1));
  await redirectOf(batchAanmaken(form({ factuur: invoice.id, uitvoerDatum: payDay })));
  const [batch] = await db.select().from(betaalbatches);
  assert.equal(batch!.totaalCents, 29_040);
  assert.match(read(await page(invoice.id)), new RegExp(`Wordt betaald met ${batch!.nummer}`));
  await db.update(chefInvoices).set({ status: "paid", paidAt: parseDutchDateTime("2026-11-04", "12:00")! });
  assert.match(read(await page(invoice.id)), /betaald op wo 4 nov 2026 /);
});

test("the page counts along: without VAT, what was expected and the difference", () => {
  const sums = (vatCents: number | null, expectedCents: number) =>
    read(createElement(Sums, { amountCents: 29_040, vatCents, expectedCents }));
  assert.match(sums(null, 23_637), /Factuur zonder btw vul eerst de btw in Verwacht voor het aangevinkte werk € 236,37$/);
  assert.match(sums(5_040, 23_637), /\(btw is 21%\) € 240,00 .* Verschil \+€ 3,63 De chef vraagt € 3,63 meer dan het aangevinkte werk\. Goedkeuren kan alleen met een reden/);
  assert.match(sums(5_040, 25_000), /Verschil € -10,00 De chef vraagt € 10,00 minder dan het aangevinkte werk/);
  assert.match(sums(5_040, 24_000), /Verschil € 0,00$/);
  assert.match(sums(2_398, 26_642), /\(btw is 9%\) € 266,42 .* Verschil € 0,00$/);
  assert.match(sums(29_000, 24_000), /meer dan 21% btw/);
});

test("somebody types the VAT: empty and impossible amounts are refused, and none is an answer", async () => {
  const chef = await zzpChef();
  await worked(chef);
  const invoice = await sent(chef, { amountCents: 12_100 });
  assert.match(await approve(invoice.id, { vatEur: "" }), /^Btw: vul in hoeveel btw/);
  assert.match(await approve(invoice.id, { vatEur: "twintig" }), /^Btw: Dit is geen bedrag/);
  assert.match(await approve(invoice.id, { vatEur: "-1" }), /^Btw: .*onder nul/);
  // € 121 with 21% VAT holds € 21 at most.
  assert.match(await approve(invoice.id, { vatEur: "121" }), /^Btw: dit kan niet kloppen/);
  assert.match(await approve(invoice.id, { vatEur: "25" }), /^Btw: dit kan niet kloppen/);
  assert.equal((await invoiceOf(invoice.id)).vatCents, null);
  assert.equal(await approve(invoice.id, { vatEur: "0" }), DONE);
  assert.equal((await invoiceOf(invoice.id)).vatCents, 0);
});

test("work stands on one invoice, also when two pages were open", async () => {
  const chef = await zzpChef();
  const { hours } = await worked(chef);
  const claim = await claimFor(chef);
  const first = await sent(chef, { amountCents: 23_650 });
  const second = await sent(chef, { amountCents: 23_650 });
  const open = await page(second.id);
  assert.equal(tickedOn(show(open)).length, 2);
  assert.equal(await approve(first.id), DONE);

  assert.match(await approve(second.id, {}, open), /het openstaande werk is intussen veranderd/);
  assert.equal((await invoiceOf(second.id)).status, "submitted");
  assert.deepEqual((await itemsOf(first.id)).map((i) => i.shiftHoursId ?? i.expenseClaimId).sort(), [hours.id, claim.id].sort());
  assert.deepEqual(boxes(show(await page(second.id))), []);
  // Pressing twice on the same invoice does nothing more.
  assert.match(await approve(first.id, { work: [] }, open), /over deze factuur is al beslist/);
});

test("payroll and an invoice never pay the same hours or claim", async () => {
  const chef = await zzpChef("both");
  const { hours } = await worked(chef);
  const claim = await claimFor(chef);
  const invoice = await sent(chef, { amountCents: 23_650 });
  const open = await page(invoice.id);

  // Payroll is just ahead.
  assert.match(
    await rivalFirst(() => payrollBatch([hours.id], [claim.id]), () => approve(invoice.id, {}, open)),
    /het openstaande werk is intussen veranderd/,
  );
  assert.equal(await paidByPayroll(hours.id), 1);
  assert.deepEqual(await itemsOf(invoice.id), []);
  await db.update(payrollBatches).set({ status: "void" });
  await db.update(payrollBatchLines).set({ status: "void" });

  // Now the invoice is.
  const batch = await rivalFirst(() => approve(invoice.id, {}, open), () => payrollBatch([hours.id], [claim.id]));
  assert.deepEqual(batch, { ok: false, reason: "no-rows" });
  assert.equal((await itemsOf(invoice.id)).length, 2);
});

test("payroll and an approval at the same moment pay the hours once", async () => {
  const chef = await zzpChef("both");
  const { hours } = await worked(chef);
  const invoice = await sent(chef);
  const open = await page(invoice.id);
  const [approved, batch] = await Promise.all([approve(invoice.id, {}, open), payrollBatch([hours.id])]);
  assert.equal(Number(approved === DONE) + Number(batch.ok), 1);
  assert.equal((await itemsOf(invoice.id)).length + (await paidByPayroll(hours.id)), 1);
});

test("whoever waited for hours or a claim looks again what is open before paying", async () => {
  const chef = await zzpChef("both");
  const { hours } = await worked(chef);
  const claim = await claimFor(chef);
  const invoice = await sent(chef, { amountCents: 23_650 });
  const [other] = await db.insert(payrollBatches).values({ periodStart: october.start, periodEnd: october.end }).returning();
  const open = await page(invoice.id);

  for (const [table, work] of [
    ["shift_hours", { shiftHoursId: hours.id, amountCents: 22_400 }],
    ["chef_expense_claims", { expenseClaimId: claim.id, amountCents: 1_250 }],
  ] as const) {
    const byPayroll = (tx: TxConn) => tx.insert(payrollBatchLines).values({ batchId: other!.id, clientAmountCents: 0, ...work });
    assert.match(await whileWaitingFor(table, byPayroll, () => approve(invoice.id, {}, open)), /het openstaande werk is intussen veranderd/, table);
    assert.deepEqual([(await invoiceOf(invoice.id)).status, (await itemsOf(invoice.id)).length], ["submitted", 0], table);
    await db.delete(payrollBatchLines);

    const byInvoice = (tx: TxConn) => tx.insert(chefInvoiceItems).values({ chefInvoiceId: invoice.id, ...work });
    const batch = await whileWaitingFor(table, byInvoice, () => payrollBatch([hours.id], [claim.id]));
    assert.deepEqual([batch.ok, batch.ok && batch.rowCount], [true, 1], `${table}: only the other one goes along`);
    const [line] = await db.select().from(payrollBatchLines);
    assert.deepEqual([line!.shiftHoursId === null, line!.expenseClaimId === null], [table === "shift_hours", table !== "shift_hours"]);
    await db.delete(payrollBatchLines);
    await db.delete(chefInvoiceItems);
  }
});

test("hours are paid once when a chef goes from payroll to invoices and back within a month", async () => {
  const chef = await zzpChef("payroll");
  const type = (employmentType: "payroll" | "zzp") => db.update(chefs).set({ employmentType }).where(eq(chefs.id, chef.id));
  const first = await worked(chef, "2026-10-05");
  assert.ok((await payrollBatch([])).ok);

  await type("zzp");
  const second = await worked(chef, "2026-10-14");
  const month = { periodFrom: "2026-10-01", periodTo: "2026-10-31" };
  const invoice = await sent(chef, month);
  const shown = await page(invoice.id);
  assert.deepEqual(boxes(show(shown)), [{ value: `hours:${second.hours.id}=22400`, on: true }], "payroll has the first shift");
  assert.equal(await approve(invoice.id, {}, shown), DONE);

  await type("payroll");
  const third = await worked(chef, "2026-10-26");
  const last = await payrollBatch([]);
  assert.equal(last.ok && last.rowCount, 1);
  const paid = await Promise.all([first, second, third].map((job) => paidByPayroll(job.hours.id)));
  assert.deepEqual(paid, [1, 0, 1]);
  assert.deepEqual((await itemsOf(invoice.id)).map((i) => i.shiftHoursId), [second.hours.id]);
});

test("cancelling the payment does not hand the hours to payroll", async () => {
  const chef = await zzpChef("both");
  const { hours } = await worked(chef);
  const invoice = await sent(chef);
  assert.equal(await approve(invoice.id), DONE);
  const payDay = nextBankDay(addDaysToKey(amsterdamDayKey(new Date()), 1));
  await redirectOf(batchAanmaken(form({ factuur: invoice.id, uitvoerDatum: payDay })));
  const [batch] = await db.select().from(betaalbatches);
  await redirectOf(batchAnnuleren(form({ batchId: batch!.id })));
  assert.equal((await invoiceOf(invoice.id)).status, "approved");
  assert.deepEqual(await payrollBatch([hours.id]), { ok: false, reason: "no-rows" });
});

test("a correction of hours on an earlier invoice is settled with the next one, once", async () => {
  const chef = await zzpChef();
  const { hours } = await worked(chef, "2026-10-12");
  assert.equal(await approve((await sent(chef)).id), DONE);
  await shorten(hours.id);
  const next = await worked(chef, "2026-11-03");

  const invoice = await sent(chef, { periodFrom: "2026-11-01", periodTo: "2026-11-30", amountCents: 22_400 });
  const shown = await page(invoice.id);
  assert.deepEqual(tickedOn(show(shown)), [`correction:${hours.id}=-2800`, `hours:${next.hours.id}=22400`]);
  assert.match(read(shown), /Correctie van uren die al op een factuur staan \(Eerder klaar\) € -28,00/);
  assert.match(await approve(invoice.id), /hoger dan het aangevinkte werk/);
  assert.equal(await approve(invoice.id, { approvalReason: "Verrekenen we volgende maand apart" }), DONE);
  assert.equal((await invoiceOf(invoice.id)).expectedCents, 19_600);
  assert.deepEqual(await openWorkOf(chef.id), []);
  assert.match(read(await page(invoice.id)), /Correctie \(Eerder klaar\) € -28,00/);
});

test("hours that were corrected while the page was open are looked at again", async () => {
  const chef = await zzpChef();
  const { hours } = await worked(chef);
  const invoice = await sent(chef);
  const open = await page(invoice.id);
  await shorten(hours.id);
  assert.match(await approve(invoice.id, {}, open), /het openstaande werk is intussen veranderd/);
  assert.deepEqual(tickedOn(show(await page(invoice.id))), [`hours:${hours.id}=19600`]);
});

test("work of somebody else, and what is no work at all, is refused", async () => {
  const chef = await zzpChef();
  const { hours } = await worked(chef);
  const elsewhere = await worked(await zzpChef());
  const invoice = await sent(chef);
  for (const extra of [`hours:${elsewhere.hours.id}=22400`, `hours:${hours.id}=30000`, "hours:geen", "x"]) {
    assert.match(await approve(invoice.id, { work: [extra] }), /het openstaande werk is intussen veranderd/, extra);
  }
  // The same box twice is one box.
  const box = `hours:${hours.id}=22400`;
  assert.equal(await approve(invoice.id, { work: [box, box] }), DONE);
  assert.equal((await itemsOf(invoice.id)).length, 1);
});

test("without any work an invoice is approved with a reason only, and what is left out stays open", async () => {
  const chef = await zzpChef();
  const { hours } = await worked(chef);
  const invoice = await sent(chef, { amountCents: 5_000 });
  assert.match(await approve(invoice.id, { work: [] }), /hoger dan het aangevinkte werk/);
  assert.equal(await approve(invoice.id, { work: [], approvalReason: "Proefdag van september" }), DONE);
  assert.match(read(await page(invoice.id)), /Er is geen werk aangevinkt/);
  assert.deepEqual((await openWorkOf(chef.id)).map((w: OpenWork) => w.key), [`hours:${hours.id}`]);
});

test("another invoice for the same days or with the same number stands on top", async () => {
  const chef = await zzpChef();
  const days = { periodFrom: "2026-10-01", periodTo: "2026-10-31" };
  const other = await sent(chef, { ...days, reference: "F 12", amountCents: 10_000 });
  await sent(chef, { ...days, reference: "F13", status: "rejected" });
  await sent(await zzpChef(), { ...days, reference: "F12" });
  const about = async (v: Partial<typeof chefInvoices.$inferInsert>) => {
    const { id } = await sent(chef, v);
    const text = read(await page(id));
    await db.delete(chefInvoices).where(eq(chefInvoices.id, id));
    return /Deze chef stuurde nog een factuur (.*?): (.*?)\. Kijk of/.exec(text)?.slice(1).map((s) => s.trim()) ?? null;
  };
  const named = "€ 100,00, F 12, ingediend";
  assert.deepEqual(await about({ reference: "f12" }), ["met hetzelfde nummer", named]);
  assert.deepEqual(await about({ periodFrom: "2026-10-31" }), ["over dezelfde dagen", named]);
  assert.deepEqual(await about({ ...days, reference: "F12" }), ["met hetzelfde nummer en over dezelfde dagen", named]);
  assert.equal(await about({ periodFrom: "2026-11-01", periodTo: "2026-11-30", reference: "F14" }), null);
  assert.equal(await about({}), null);
  assert.ok(show(await page((await sent(chef, days)).id)).includes(`/admin/business/chef-invoices/${other.id}`));
});

test("shifts whose hours are not approved yet are named, or they would be paid now and again later", async () => {
  const chef = await zzpChef();
  await worked(chef, "2026-10-12");
  const inState = async (status: (typeof shiftHours.$inferInsert)["status"], day: string, of = chef) => {
    const made = await worked(of, day);
    await db.update(shiftHours).set({ status }).where(eq(shiftHours.id, made.hours.id));
    return made;
  };
  const signed = await inState("client_signed", "2026-10-14");
  await inState("draft", "2026-11-03");
  await inState("void", "2026-10-15");
  await inState("exported", "2026-10-16");
  await inState("draft", "2026-10-14", await zzpChef());
  const invoice = await sent(chef, { periodFrom: "2026-10-01", periodTo: "2026-10-31", amountCents: 44_800 });
  const shown = await page(invoice.id);
  assert.match(
    read(shown),
    new RegExp(`Nog niet goedgekeurd zijn de uren van wo 14 okt 2026 bij ${signed.client.companyName} ?\\. Staat zo’n dienst op deze factuur\\?`),
  );
  assert.ok(show(shown).includes(`href="/admin/business/hours/${signed.hours.id}"`));
  assert.equal(boxes(show(shown)).length, 1, "it cannot be ticked yet");

  await db.update(shiftHours).set({ status: "admin_approved" }).where(eq(shiftHours.id, signed.hours.id));
  const after = await page(invoice.id);
  assert.doesNotMatch(read(after), /Nog niet goedgekeurd/);
  assert.equal(tickedOn(show(after)).length, 2);

  // Without a period every shift may be on it. Five are named.
  for (const day of ["2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10", "2026-11-11"]) await inState("submitted", day);
  assert.match(read(await page((await sent(chef)).id)), /uren van wo 11 nov 2026 .* vr 6 nov 2026 .* en nog 2\./);
});

test("an earlier approval that names no work is said, on that invoice and on the next", async () => {
  const chef = await zzpChef();
  await worked(chef);
  const old = await sent(chef, { status: "approved" });
  assert.match(read(await page(old.id)), /niet vastgelegd voor welk werk/);
  assert.match(read(await page((await sent(chef)).id)), /Bij één eerdere factuur van deze chef is niet vastgelegd/);
});

test("rejecting tells the chef why, and keeps the work open", async () => {
  const chef = await zzpChef();
  await worked(chef);
  const invoice = await sent(chef);
  assert.match(read(await page(invoice.id)), /Reden \(de chef leest dit\)/);
  const to = await redirectOf(decideAction(form({ id: invoice.id, decision: "rejected", decisionNote: "Het nummer ontbreekt" })));
  assert.match(to, /ok=rejected/);
  assert.equal((await openWorkOf(chef.id)).length, 1);
  asChef(chef);
  assert.match(read(await facturen()), /Het nummer ontbreekt/);
});

test("rejecting or marking paid is only done together with its line in the log", async () => {
  const chef = await zzpChef();
  const submitted = await sent(chef);
  const approvedOne = await sent(chef, { status: "approved" });
  const decide = (id: string, decision: "rejected" | "paid") => decideChefInvoice({ id, decidedBy: office.id, decision });
  await db.execute(sql`create function no_log() returns trigger language plpgsql as $$ begin raise exception 'connection lost'; end $$`);
  await db.execute(sql`create trigger no_log before insert on audit_log for each row execute function no_log()`);
  try {
    await assert.rejects(decide(submitted.id, "rejected"));
    await assert.rejects(decide(approvedOne.id, "paid"));
  } finally {
    await db.execute(sql`drop function no_log() cascade`);
  }
  assert.deepEqual([(await invoiceOf(submitted.id)).status, (await invoiceOf(approvedOne.id)).status], ["submitted", "approved"]);
  const bells = () => db.select().from(notifications).where(eq(notifications.userId, chef.userId!));
  assert.deepEqual(await bells(), [], "the chef hears nothing of what did not happen");

  assert.deepEqual(await decide(submitted.id, "rejected"), { ok: true });
  assert.deepEqual(await decide(approvedOne.id, "paid"), { ok: true });
  const paid = await invoiceOf(approvedOne.id);
  assert.ok(paid.paidAt && paid.decidedBy === office.id);
  assert.deepEqual(await decide(approvedOne.id, "paid"), { ok: false, reason: "wrong-state" });
  assert.deepEqual(await decide(crypto.randomUUID(), "rejected"), { ok: false, reason: "wrong-state" });
  const log = await db.select().from(auditLog).where(eq(auditLog.resource, "chef_invoices")).orderBy(auditLog.action);
  assert.deepEqual(
    log.map((line) => [line.action, line.resourceId, line.userId, line.after]),
    [
      ["chef_invoice.paid", approvedOne.id, office.id, { decision: "paid" }],
      ["chef_invoice.rejected", submitted.id, office.id, { decision: "rejected" }],
    ],
  );
  assert.equal((await bells()).length, 2);
});

test("an invoice that just went into a payment batch is not marked paid by hand", async () => {
  const chef = await zzpChef();
  const { id } = await sent(chef, { status: "approved" });
  const [batch] = await db.insert(betaalbatches).values({ nummer: "BET-2026-0001", uitvoerDatum: "2026-11-02", aantalRegels: 1, totaalCents: 22_400 }).returning();
  const intoBatch = (tx: TxConn) =>
    tx.insert(betaalbatchRegels).values({
      batchId: batch!.id, chefId: chef.id, chefInvoiceId: id, bedragCents: 22_400, omschrijving: "Uitbetaling",
      naamSnapshot: chef.fullName, ibanEncrypted: chef.ibanEncrypted!,
    });
  const answer = await whileWaitingFor("chef_invoices", intoBatch, () => decideChefInvoice({ id, decidedBy: office.id, decision: "paid" }));
  assert.deepEqual(answer, { ok: false, reason: "in-payment-batch" });
  assert.equal((await invoiceOf(id)).status, "approved");
});

test("a chef who works through payroll by now still reads what became of an earlier invoice", async () => {
  const chef = await zzpChef();
  const invoice = await sent(chef, { reference: "2026-7" });
  await db.update(chefs).set({ employmentType: "payroll" }).where(eq(chefs.id, chef.id));
  assert.match(read(await page(invoice.id)), /staat nu niet als zzp in het systeem/);
  await redirectOf(decideAction(form({ id: invoice.id, decision: "rejected", decisionNote: "Dit gaat via je loon" })));
  asChef(chef);
  const shown = await facturen();
  assert.match(read(shown), /Facturen zijn voor ZZP.* € 224,00 · 2026-7 Dit gaat via je loon/);
  assert.doesNotMatch(show(shown), /<form/);
});

test("the chef reads the own invoice without a note of the office, and only hours that are still open", async () => {
  const chef = await zzpChef();
  await worked(chef, "2026-10-12", 1_237);
  const invoice = await sent(chef, { reference: "2026-7", amountCents: 30_000 });
  const reason = "Uitzondering voor deze klant";
  const chefPage = async () => {
    asChef(chef);
    const html = show(await facturen());
    asOffice();
    return html;
  };
  assert.match(await chefPage(), /<strong>€\s236,37<\/strong> aan goedgekeurde uren \(1 /);
  // The office tells the chef about a correction itself. Until then this is what the chef got a mail about.
  const { hours } = await worked(chef, "2026-10-13");
  await shorten(hours.id);
  assert.match(await chefPage(), /<strong>€\s460,37<\/strong> aan goedgekeurde uren \(2 /);
  await db.update(shiftHours).set({ status: "void" }).where(eq(shiftHours.id, hours.id));

  assert.equal(await approve(invoice.id, { approvalReason: reason }), DONE);
  const next = await worked(chef, "2026-10-19");
  const html = await chefPage();
  assert.match(html, /<strong>€\s224,00<\/strong> aan goedgekeurde uren \(1 /);
  assert.match(html, /2026-7/);
  for (const secret of [reason, "236,37", next.client.companyName, "45,00", "360,00"]) assert.ok(!html.includes(secret), secret);

  const bells = await db.select().from(notifications).where(eq(notifications.userId, chef.userId!));
  assert.deepEqual(bells.map((b) => b.title), ["Je factuur is goedgekeurd"]);
  assert.doesNotMatch(JSON.stringify([bells, await listChefInvoices(chef.id)]), /Uitzondering|23637|expected|approvalReason/);
});

test("who works through payroll, or has no type yet, sends no invoice", async () => {
  for (const type of ["payroll", null] as const) {
    const chef = await zzpChef(type);
    const [saved] = await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 100 }).returning();
    const send = { chefId: chef.id, actorUserId: chef.userId! };
    assert.deepEqual(await createChefInvoice({ ...send, amountCents: 100, submit: true }), { ok: false, reason: "not-zzp" });
    assert.deepEqual(await submitChefInvoice({ ...send, id: saved!.id }), { ok: false, reason: "not-zzp" });
    assert.deepEqual((await db.select().from(chefInvoices).where(eq(chefInvoices.chefId, chef.id))).map((i) => i.status), ["concept"]);
  }
  assert.deepEqual(await db.select().from(notifications), []);

  // The page was open when the type changed.
  const chef = await zzpChef();
  asChef(chef);
  const open = await facturen();
  await db.update(chefs).set({ employmentType: "payroll" }).where(eq(chefs.id, chef.id));
  assert.match(String(await actionOn(open, "submitInvoice")(null, form({ amountEuro: "100" }))), /Facturen zijn voor ZZP/);
  const upload = (await actionOn(open, "requestInvoiceUpload")({ filename: "f.pdf", mimeType: "application/pdf", sizeBytes: 10 })) as { ok: boolean; error: string };
  assert.deepEqual([upload.ok, /Facturen zijn voor ZZP/.test(upload.error)], [false, true]);
  assert.match(read(await facturen()), /Facturen zijn voor ZZP/);
});

test("an invoice sent from two tabs is stored once, and the office hears of it once", async () => {
  const chef = await zzpChef();
  const typed = { chefId: chef.id, actorUserId: chef.userId!, amountCents: 22_400, reference: "2026-7", periodFrom: "2026-10-01", submit: true };
  const file = (n: number, name = "factuur.pdf") => ({ invoiceR2Key: `chefs/${chef.id}/invoices/${n}/${name}` });
  const send = (v: object = {}) => createChefInvoice({ ...typed, ...file(1), ...v });
  const [one, two] = await Promise.all([send(), send(file(2))]);
  assert.ok(one.ok && two.ok);
  assert.equal(one.id, two.id);
  const stored = () => db.select().from(chefInvoices);
  assert.equal((await stored()).length, 1);
  const bells = () => db.select().from(notifications).where(and(eq(notifications.userId, office.id), eq(notifications.type, "chef_invoice")));
  assert.equal((await bells()).length, 1);
  assert.equal((await db.select().from(auditLog).where(eq(auditLog.action, "chef_invoice.submitted"))).length, 1);

  // Something else on it is another invoice.
  for (const v of [{ amountCents: 22_500 }, { reference: "2026-8" }, { periodFrom: "2026-10-02" }, { note: "Tweede dienst" }, file(3, "nummer-8.pdf")]) {
    assert.notEqual((await send(v)).id, one.id, JSON.stringify(v));
  }
  // So is the same one after a refusal, or a day later.
  await db.update(chefInvoices).set({ status: "rejected" });
  const again = await send();
  assert.notEqual(again.id, one.id);
  await db.update(chefInvoices).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) });
  assert.notEqual((await send()).id, again.id);
});

test("somebody who may only look sees the work and no way to decide", async () => {
  const chef = await zzpChef();
  await worked(chef);
  const invoice = await sent(chef);
  await db.insert(userPermissions).values({ userId: office.id, resource: "payroll", action: "write", effect: "revoke" });
  const shown = await page(invoice.id);
  assert.match(read(shown), /8 uur à € 28,00/);
  assert.doesNotMatch(show(shown), /<(button|input|textarea)/);
  await assert.rejects(page("geen-factuur"), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  await assert.rejects(page(crypto.randomUUID()), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  const unsent = await sent(chef, { status: "concept", submittedAt: null });
  await assert.rejects(page(unsent.id), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/, "the chef did not send it yet");
  assert.deepEqual(
    await decideChefInvoice({ id: crypto.randomUUID(), decidedBy: office.id, decision: "approved", vatCents: 0, items: [] }),
    { ok: false, reason: "wrong-state" },
  );
});
