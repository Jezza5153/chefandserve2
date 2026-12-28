/**
 * From approved hours with a surcharge to what the client pays: the list, the draft, the mail, the
 * PDF, the file for the bookkeeper and the weekly mail all have the same amount.
 */
import { store } from "./_invoice-store";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import { GET as invoicesCsv } from "@/app/(admin)/admin/business/invoices/export.csv/route";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import { GET as pdfRoute } from "@/app/api/invoice/[id]/pdf/route";
import { unbilledByClient } from "@/lib/ai/read-model/kpi";
import { db } from "@/lib/db/client";
import { clients, invoices, shiftHourSurcharges, surchargeRules } from "@/lib/db/schema";
import { approveHoursRow } from "@/lib/domain/hours";
import { correctApprovedHours } from "@/lib/domain/hours-corrections";
import { sendInvoice } from "@/lib/domain/invoice-issue";
import { addInvoiceLine, listInvoiceLines } from "@/lib/domain/invoice-lines";
import { generateInvoiceForPeriod, getUnbilledByClient, voidInvoice } from "@/lib/domain/invoicing";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeHours, makeJob, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { fillCompany } from "./_company";
import { read, textOf } from "./_hours";
import { weeklyMail } from "./_weekly-mail";

useDatabase();

let office: { id: string };
beforeEach(async () => {
  store.files.clear();
  office = await signIn({ role: "owner" });
  await fillCompany();
});

const at = (day: string, time: string) => parseDutchDateTime(day, time)!;
const july = { periodStart: new Date("2026-07-01"), periodEnd: new Date("2026-07-31") };
const NIGHT: typeof surchargeRules.$inferInsert = {
  code: "night", label: "Nachttoeslag", kind: "time_window", startMinuteOfDay: 0, endMinuteOfDay: 360,
  clientPctBps: 5000, chefPctBps: 5000, enabled: true,
};

/**
 * Approved hours on 28 July from 18:00 to 02:00 with half an hour break, at 45 euro for the client and
 * 28 for the chef: 337.50 for 7:30 hours, and 42.38 for the 113 minutes at night. The chef gets
 * 210.00 and 26.37 for them.
 */
async function approvedNight() {
  const times = { startsAt: at("2026-07-28", "18:00"), endsAt: at("2026-07-29", "02:00") };
  const job = await makeJob({ shift: { ...times, createdAt: at("2026-07-01", "09:00") }, placement: { status: "completed" } });
  await db
    .update(clients)
    .set({ address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid" })
    .where(eq(clients.id, job.client.id));
  const hours = await makeHours({
    placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id,
    startedAt: times.startsAt, endedAt: times.endsAt, breakMinutes: 30, workedMinutes: 450, status: "client_signed",
  });
  assert.deepEqual(await approveHoursRow({ hoursId: hours.id, approverUserId: office.id }), { ok: true });
  const bill = () => generateInvoiceForPeriod({ clientId: job.client.id, ...july, actorUserId: office.id });
  return { ...job, hours, bill };
}
const amounts = async (invoiceId: string) => (await listInvoiceLines(invoiceId)).map((line) => [line.kind, line.amountCents]);

test("one night surcharge: the same amount in every place, and what the chef gets is in none of them", async () => {
  await db.insert(surchargeRules).values(NIGHT);
  const { client, bill } = await approvedNight();
  const [waiting] = await getUnbilledByClient();
  assert.deepEqual([waiting!.hoursCount, waiting!.totalCents], [1, 37_988]);
  assert.match(await read(await InvoicesPage({ searchParams: Promise.resolve({}) })), /€ 379,88 excl\. btw wacht op een factuur/);
  assert.equal((await unbilledByClient()).totalEur, 379.88);
  assert.match(await weeklyMail(), /Te factureren: €379,88 aan goedgekeurde uren en kosten/);

  const made = await bill();
  assert.ok(made.ok && made.status === "created");
  assert.deepEqual([made.subtotalCents, made.vatCents, made.totalCents], [37_988, 7_977, 45_965]);
  const [work, night] = await listInvoiceLines(made.invoiceId);
  assert.deepEqual([work!.kind, work!.amountCents, work!.removable], ["hours", 33_750, false]);
  assert.match(night!.description, /^Nachttoeslag 50% – .*, 28 juli$/);
  assert.deepEqual([night!.kind, night!.workedMinutes, night!.rateCents, night!.amountCents, night!.removable], ["surcharge", 113, 4500, 4_238, false]);

  assert.ok((await sendInvoice({ invoiceId: made.invoiceId, actorUserId: office.id, seenSentAt: null, seenTotalCents: 45_965 })).ok);
  const mail = textOf(mails.at(-1)!.html);
  const pdf = await pdfRoute(new Request("https://app.test.invalid"), { params: Promise.resolve({ id: made.invoiceId }) });
  const { extractText, getDocumentProxy } = await import("unpdf");
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: true });
  const csv = await (await invoicesCsv(new Request("https://app.test.invalid/export.csv"))).text();
  for (const said of [mail, text]) {
    for (const amount of ["337,50", "42,38", "379,88", "79,77", "459,65"]) assert.ok(said.includes(amount), `${amount} in ${said}`);
  }
  assert.match(csv, /;379,88;21;79,77;459,65;sent;/);
  for (const said of [mail, text, csv]) assert.doesNotMatch(said, /28,00|210,00|26,37|236,37/);

  assert.deepEqual(await getUnbilledByClient(), []);
  assert.match(await weeklyMail(), /Te factureren: €0,00/);
  assert.equal((await db.select().from(invoices).where(eq(invoices.clientId, client.id))).length, 1);
});

test("hours that are corrected after the invoice: the difference, with its surcharge, is on the next one", async () => {
  await db.insert(surchargeRules).values(NIGHT);
  const { hours, client, bill } = await approvedNight();
  const first = await bill();
  assert.ok(first.ok && first.status === "created");
  assert.ok((await sendInvoice({ invoiceId: first.invoiceId, actorUserId: office.id, seenSentAt: null })).ok);
  const [sent] = await db.select().from(invoices).where(eq(invoices.id, first.invoiceId));
  const before = await amounts(first.invoiceId);

  // An hour longer: 45 euro, and with the longer night 173 minutes at 22.50 euro an hour in place of 113.
  const { startedAt, breakMinutes, chefRateCents, clientRateCents } = hours;
  const saved = await correctApprovedHours({
    hoursId: hours.id, startedAt, endedAt: at("2026-07-29", "03:00"), breakMinutes, chefRateCents, clientRateCents,
    reason: "Later klaar", basedOn: null, actorUserId: office.id,
  });
  assert.ok(saved.ok, JSON.stringify(saved));
  const { clientDeltaCents } = saved.preview;
  assert.ok(clientDeltaCents > 4500);
  const [waiting] = await getUnbilledByClient();
  assert.deepEqual([waiting!.clientId, waiting!.hoursCount, waiting!.correctionsCount, waiting!.totalCents], [client.id, 0, 1, clientDeltaCents]);
  const euro = (clientDeltaCents / 100).toFixed(2).replace(".", ",");
  assert.match(await weeklyMail(), new RegExp(`Te factureren: €${euro} `));

  const second = await bill();
  assert.ok(second.ok && second.status === "created" && second.subtotalCents === clientDeltaCents);
  const [line] = await listInvoiceLines(second.invoiceId);
  assert.match(line!.description, new RegExp(`^Correctie op factuur ${sent!.number} – .*, 28 juli, van 7:30 naar 8:30 uur$`));
  assert.deepEqual(await amounts(first.invoiceId), before);
  assert.deepEqual(await getUnbilledByClient(), []);
});

test("without rules there is only the line of the hours", async () => {
  const { bill } = await approvedNight();
  const made = await bill();
  assert.ok(made.ok && made.status === "created");
  assert.deepEqual(await amounts(made.invoiceId), [["hours", 33_750]]);
});

test("a rule for the chef alone gives the client no line", async () => {
  await db.insert(surchargeRules).values({ ...NIGHT, clientPctBps: 0 });
  const { bill } = await approvedNight();
  const made = await bill();
  assert.ok(made.ok && made.status === "created");
  assert.deepEqual(await amounts(made.invoiceId), [["hours", 33_750]]);
});

test("cancelling a draft frees the hours with their surcharge, and a changed rule changes nothing", async () => {
  await db.insert(surchargeRules).values(NIGHT);
  const { bill } = await approvedNight();
  const first = await bill();
  assert.ok(first.ok && first.status === "created");
  await db.update(surchargeRules).set({ clientPctBps: 10_000, label: "Anders" });
  assert.ok((await voidInvoice({ invoiceId: first.invoiceId, actorUserId: office.id })).ok);
  assert.equal((await getUnbilledByClient())[0]!.totalCents, 37_988);
  const second = await bill();
  assert.ok(second.ok && second.status === "created");
  assert.deepEqual(await amounts(second.invoiceId), [["hours", 33_750], ["surcharge", 4_238]]);
  assert.match((await listInvoiceLines(second.invoiceId))[1]!.description, /^Nachttoeslag 50% – /);
});

test("hours that are billed already get no surcharge later: the office typed it by hand", async () => {
  // Billed before surcharges were stored with the approval.
  const { hours, bill } = await approvedNight();
  const made = await bill();
  assert.ok(made.ok && made.status === "created");
  const typed = await addInvoiceLine({
    invoiceId: made.invoiceId, kind: "fee", description: "Nachttoeslag", amountCents: 4_238, userId: office.id,
  });
  assert.ok(typed.ok);
  await db.insert(shiftHourSurcharges).values({
    shiftHoursId: hours.id, ruleCode: "night", label: "Nachttoeslag", minutes: 113,
    clientPctBps: 5000, chefPctBps: 5000, baseClientRateCents: 4500, baseChefRateCents: 2800,
    clientAmountCents: 4_238, chefAmountCents: 2_637,
  });
  assert.deepEqual(await getUnbilledByClient(), []);
  assert.match(await weeklyMail(), /Te factureren: €0,00/);
  const again = await bill();
  assert.ok(again.ok && again.status === "exists");
  assert.deepEqual(await amounts(made.invoiceId), [["hours", 33_750], ["fee", 4_238]]);
});
