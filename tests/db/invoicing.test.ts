/** Billing hours to the client: every approved hour once, whatever payroll did with it. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { generateInvoiceAction } from "@/app/(admin)/admin/business/invoices/actions";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefExpenseClaims,
  clients,
  invoiceLines,
  invoices,
  shiftHourCorrections,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import { voidHours } from "@/lib/domain/hours-admin";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { addInvoiceLine, deleteInvoiceLine, listInvoiceLines, setOrderNumber } from "@/lib/domain/invoice-lines";
import { markInvoicePaid } from "@/lib/domain/invoice-payments";
import { generateInvoiceForPeriod, getUnbilledByClient, voidInvoice } from "@/lib/domain/invoicing";

import { useDatabase } from "../_support/db";
import {
  makeClient,
  makeChef,
  makeHours,
  makePlacement,
  makeShift,
  makeUser,
  redirectOf,
  signIn,
} from "../_support/factories";
import { transaction } from "../_support/preload";
import { fillCompany } from "./_company";
import { form, read } from "./_hours";
import { weeklyMail } from "./_weekly-mail";

useDatabase();

const day = (d: number) => new Date(`2026-10-${String(d).padStart(2, "0")}T00:00:00Z`);

/** A client with approved hours (8 x 45 euro) on each of the given October days. */
async function clientWithHours(days: number[], v: Partial<typeof shiftHours.$inferInsert> = {}) {
  const client = await makeClient();
  const chef = await makeChef();
  const actor = await makeUser();
  const hours = [];
  for (const d of days) {
    const startsAt = new Date(day(d).getTime() + 10 * 3600_000);
    const shift = await makeShift({ clientId: client.id, startsAt, status: "completed" });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    hours.push(
      await makeHours({
        placementId: placement.id,
        shiftId: shift.id,
        chefId: chef.id,
        clientId: client.id,
        startedAt: startsAt,
        ...v,
      }),
    );
  }
  const bill = (from: number, to: number) =>
    generateInvoiceForPeriod({
      clientId: client.id,
      periodStart: day(from),
      periodEnd: day(to),
      actorUserId: actor.id,
    });
  return { client, chef, actor, hours, bill };
}

/** Do `other` just before the next change is written, after everything was read for it. */
function justBeforeWriting(t: TestContext, other: () => Promise<unknown>) {
  const { run } = transaction;
  transaction.run = async (fn) => {
    transaction.run = run;
    await other();
    return run(fn);
  };
  t.after(() => void (transaction.run = run));
}

const passOn = (chefId: string, clientId: string) =>
  db.insert(chefExpenseClaims).values({
    chefId,
    clientId,
    category: "parkeren",
    amountCents: 1000,
    sellAmountCents: 1500,
    status: "approved",
  });

async function invoiceOf(res: Awaited<ReturnType<typeof generateInvoiceForPeriod>>) {
  assert.ok(res.ok && res.status !== "empty", JSON.stringify(res));
  const [row] = await db.select().from(invoices).where(eq(invoices.id, res.invoiceId));
  return row!;
}

test("hours that payroll already has are still billed", async () => {
  const { client, bill } = await clientWithHours([5, 6], { status: "exported", payingitExportedAt: day(20) });
  const [waiting] = await getUnbilledByClient();
  assert.equal(waiting!.clientId, client.id);
  assert.equal(waiting!.hoursCount, 2);
  assert.equal(waiting!.totalCents, 72_000);

  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 72_000);
  assert.deepEqual(await getUnbilledByClient(), []);
});

test("hours that are not approved are not billed", async () => {
  const { bill } = await clientWithHours([5], { status: "client_signed" });
  assert.deepEqual(await getUnbilledByClient(), []);
  assert.deepEqual(await bill(1, 31), { ok: true, status: "empty" });
});

test("a second invoice bills only what is not on the first", async () => {
  const { bill } = await clientWithHours([5, 20]);
  assert.equal((await invoiceOf(await bill(1, 10))).subtotalCents, 36_000);
  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 36_000);
  assert.deepEqual(await bill(2, 30), { ok: true, status: "empty" });
});

test("two invoices made at the same moment never share hours", async () => {
  const { bill, hours } = await clientWithHours([5, 20, 28]);
  // The first period holds two of the three days, the second all three.
  const [first, second] = await Promise.all([bill(1, 25), bill(2, 31)]);
  const lines = await db.select().from(invoiceLines);
  assert.deepEqual(lines.map((l) => l.shiftHoursId).sort(), hours.map((h) => h.id).sort());
  assert.equal((await invoiceOf(first)).subtotalCents, 72_000);
  assert.equal((await invoiceOf(second)).subtotalCents, 36_000);
});

test("hours that lapse while the invoice is being made are not on it", async (t) => {
  const { actor, bill, hours } = await clientWithHours([5, 6]);
  justBeforeWriting(t, () => voidHours({ hoursId: hours[0]!.id, actorUserId: actor.id, reason: "No-show" }));
  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 36_000);
  assert.deepEqual((await db.select().from(invoiceLines)).map((l) => l.shiftHoursId), [hours[1]!.id]);
});

test("a receipt is on one invoice, also when another invoice takes it at the same moment", async (t) => {
  const { chef, client, bill } = await clientWithHours([5, 20]);
  await passOn(chef.id, client.id);
  let other: Awaited<ReturnType<typeof bill>> | undefined;
  justBeforeWriting(t, async () => void (other = await bill(20, 31)));
  assert.equal((await invoiceOf(await bill(1, 10))).subtotalCents, 36_000);
  assert.equal((await invoiceOf(other!)).subtotalCents, 37_500);
});

test("a receipt that gets another amount while the invoice is being made is billed for that amount", async (t) => {
  const { chef, client, bill } = await clientWithHours([5]);
  await passOn(chef.id, client.id);
  justBeforeWriting(t, () => db.update(chefExpenseClaims).set({ sellAmountCents: 1_200 }));
  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 37_200);
});

test("hours approved while the draft is open are added to it, and what somebody typed on it stays", async () => {
  const { actor, bill, hours } = await clientWithHours([5, 6, 7], { status: "client_signed" });
  const approve = (i: number) => db.update(shiftHours).set({ status: "admin_approved" }).where(eq(shiftHours.id, hours[i]!.id));
  await approve(0);
  const first = await invoiceOf(await bill(1, 31));
  const typed = await addInvoiceLine({ invoiceId: first.id, kind: "fee", description: "Voorrijden", amountCents: 1000, userId: actor.id });
  assert.ok(typed.ok);

  await approve(1);
  assert.equal((await getUnbilledByClient())[0]!.hoursCount, 1);
  const again = await bill(1, 31);
  assert.ok(again.ok && again.status === "extended", JSON.stringify(again));
  assert.deepEqual([again.invoiceId, again.lineCount, again.subtotalCents, again.vatCents], [first.id, 1, 73_000, 15_330]);

  // The button on the list asks only for the days that are left: the same draft has them.
  await approve(2);
  const left = await bill(7, 7);
  assert.ok(left.ok && left.status === "extended" && left.invoiceId === first.id);
  assert.deepEqual(await moneyOf(first.id), [109_000, 22_890, 131_890, 2100]);
  assert.deepEqual((await listInvoiceLines(first.id)).map((line) => line.kind), ["hours", "hours", "hours", "fee"]);

  const nothing = await bill(1, 31);
  assert.ok(nothing.ok && nothing.status === "exists" && nothing.invoiceId === first.id);
  assert.equal((await db.select().from(invoices)).length, 1);
});

test("hours approved after the invoice of their period was issued come on a second one", async () => {
  const { client, actor, bill, hours } = await clientWithHours([5, 6]);
  await fillCompany();
  await db.update(clients).set({ address: "Kade 2", city: "Teststad" }).where(eq(clients.id, client.id));
  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, hours[1]!.id));
  const first = await invoiceOf(await bill(1, 31));
  assert.ok((await issueInvoice({ invoiceId: first.id, actorUserId: actor.id })).ok);
  await db.update(shiftHours).set({ status: "admin_approved" }).where(eq(shiftHours.id, hours[1]!.id));

  const res = await bill(1, 31);
  assert.ok(res.ok && res.status === "created");
  const second = await invoiceOf(res);
  assert.notEqual(second.id, first.id);
  assert.deepEqual([second.periodStart, second.periodEnd, second.subtotalCents], [first.periodStart, first.periodEnd, 36_000]);
  assert.deepEqual(await moneyOf(first.id), [36_000, 7_560, 43_560, 2100]);
  assert.deepEqual(await getUnbilledByClient(), []);
});

test("a draft that is issued while hours are added to it stays as it was, and the hours come on a next one", async (t) => {
  const { client, actor, bill, hours } = await clientWithHours([5, 6]);
  await fillCompany();
  await db.update(clients).set({ address: "Kade 2", city: "Teststad" }).where(eq(clients.id, client.id));
  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, hours[1]!.id));
  const first = await invoiceOf(await bill(1, 31));
  await db.update(shiftHours).set({ status: "admin_approved" }).where(eq(shiftHours.id, hours[1]!.id));

  justBeforeWriting(t, async () => assert.ok((await issueInvoice({ invoiceId: first.id, actorUserId: actor.id })).ok));
  const res = await bill(1, 31);
  assert.ok(res.ok && res.status === "created", JSON.stringify(res));
  assert.notEqual(res.invoiceId, first.id);
  assert.equal((await listInvoiceLines(first.id)).length, 1);
  assert.deepEqual([await moneyOf(first.id), await moneyOf(res.invoiceId)], [[36_000, 7_560, 43_560, 2100], [36_000, 7_560, 43_560, 2100]]);
});

test("new hours never land on the draft of a credit invoice", async () => {
  const { client, bill } = await clientWithHours([5, 6]);
  const first = await invoiceOf(await bill(5, 5));
  await db.update(invoices).set({ status: "sent", number: "2026-0001" }).where(eq(invoices.id, first.id));
  const [credit] = await db
    .insert(invoices)
    .values({ number: "concept-1", clientId: client.id, billToName: "Hotel", periodStart: day(1), periodEnd: day(31), issueDate: day(31), dueDate: day(31), creditsInvoiceId: first.id })
    .returning();
  const res = await bill(1, 31);
  assert.ok(res.ok && res.status === "created" && res.invoiceId !== credit!.id, JSON.stringify(res));
  assert.deepEqual(await listInvoiceLines(credit!.id), []);
});

test("two clicks at the same moment give one draft", async () => {
  const { bill } = await clientWithHours([5, 6]);
  const [one, two] = await Promise.all([bill(1, 31), bill(1, 31)]);
  assert.equal((await invoiceOf(one)).id, (await invoiceOf(two)).id);
  assert.equal((await db.select().from(invoices)).length, 1);
  assert.equal((await db.select().from(invoiceLines)).length, 2);
});

test("the database refuses the same hours on a second live line", async () => {
  const { bill, hours } = await clientWithHours([5]);
  const invoice = await invoiceOf(await bill(1, 31));
  const again = { invoiceId: invoice.id, shiftHoursId: hours[0]!.id, description: "Nog een keer", amountCents: 1 };
  await assert.rejects(db.insert(invoiceLines).values(again), { code: "23505" });
  // A surcharge belongs to the same hours and may stand next to them.
  await db.insert(invoiceLines).values({ ...again, kind: "surcharge" });
});

test("cancelling an invoice frees its hours, and the cancelled one still reads the same", async () => {
  const { actor, hours, bill } = await clientWithHours([5, 6]);
  const first = await invoiceOf(await bill(1, 31));
  const before = await listInvoiceLines(first.id);

  assert.deepEqual(await voidInvoice({ invoiceId: first.id, actorUserId: actor.id }), { ok: true, wasCredit: false });
  assert.deepEqual(await listInvoiceLines(first.id), before);
  const kept = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, first.id));
  assert.deepEqual(kept.map((l) => l.shiftHoursId).sort(), hours.map((h) => h.id).sort());
  assert.equal((await getUnbilledByClient())[0]!.totalCents, 72_000);

  const second = await invoiceOf(await bill(1, 31));
  assert.notEqual(second.id, first.id);
  assert.equal(second.subtotalCents, 72_000);
  assert.deepEqual(await getUnbilledByClient(), []);
});

test("cancelling an invoice frees its receipts too", async () => {
  const { actor, chef, client, bill } = await clientWithHours([5]);
  await passOn(chef.id, client.id);
  const first = await invoiceOf(await bill(1, 31));
  assert.equal(first.subtotalCents, 37_500);
  await voidInvoice({ invoiceId: first.id, actorUserId: actor.id });
  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 37_500);
});

test("an invoice that is issued, sent or paid cannot be cancelled or changed and keeps its hours", async () => {
  const { actor, bill } = await clientWithHours([5]);
  const invoice = await invoiceOf(await bill(1, 31));
  const refused = async () => {
    assert.equal((await voidInvoice({ invoiceId: invoice.id, actorUserId: actor.id })).ok, false);
    const extra = { invoiceId: invoice.id, kind: "fee" as const, description: "Extra", amountCents: 1000, userId: actor.id };
    assert.equal((await addInvoiceLine(extra)).ok, false);
    assert.deepEqual(await getUnbilledByClient(), []);
  };
  await db.update(invoices).set({ issuedAt: new Date() }).where(eq(invoices.id, invoice.id));
  await refused();
  // Sent before the moment of issue was kept.
  await db.update(invoices).set({ status: "sent", issuedAt: null }).where(eq(invoices.id, invoice.id));
  await refused();
  assert.ok((await markInvoicePaid({ invoiceId: invoice.id, actorUserId: actor.id })).ok);
  await refused();
});

/* ----- the lines of a draft ------------------------------------------------- */

const moneyOf = async (id: string) => {
  const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
  return [row!.subtotalCents, row!.vatCents, row!.totalCents, row!.vatRateBps];
};

test("ten equal shifts: making the invoice and changing a line add up to the same cent", async () => {
  // 6:40 at 33.80 is 225.33 each. Over 2,253.30 the VAT is 473.19; per shift it would end at 473.20.
  const { actor, bill } = await clientWithHours([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], { workedMinutes: 400, clientRateCents: 3380 });
  const invoice = await invoiceOf(await bill(1, 31));
  const made = [225_330, 47_319, 272_649, 2100];
  assert.deepEqual(await moneyOf(invoice.id), made);

  const added = await addInvoiceLine({ invoiceId: invoice.id, kind: "expense", description: "Maaltijden", amountCents: 1_055, vatRateBps: 900, userId: actor.id });
  assert.ok(added.ok);
  // 9% of 10.55 is 0.95.
  assert.deepEqual(await moneyOf(invoice.id), [226_385, 47_414, 273_799, 2100]);
  assert.deepEqual(await deleteInvoiceLine({ lineId: added.lineId, userId: actor.id }), { ok: true, freedCost: false });
  assert.deepEqual(await moneyOf(invoice.id), made);
  const logged = (await db.select().from(auditLog).where(eq(auditLog.resourceId, added.lineId))).map((entry) => entry.action);
  assert.deepEqual(logged.sort(), ["invoices.line_added", "invoices.line_removed"]);
});

test("a line without VAT says why, and only kinds a person can type are accepted", async () => {
  const { actor, bill } = await clientWithHours([5]);
  const { id } = await invoiceOf(await bill(1, 31));
  const add = (v: Partial<Parameters<typeof addInvoiceLine>[0]>) =>
    addInvoiceLine({ invoiceId: id, kind: "fee", description: "Voorrijden", amountCents: 1000, userId: actor.id, ...v });
  for (const wrong of [
    { vatRateBps: 0 }, { vatRateBps: 2100, vatNote: "exempt" as const }, { vatRateBps: 600 },
    { kind: "hours" as const }, { kind: "surcharge" as const },
  ]) {
    assert.equal((await add(wrong)).ok, false, JSON.stringify(wrong));
  }
  assert.ok((await add({ vatRateBps: 0, vatNote: "exempt" })).ok && (await add({ vatRateBps: 0, vatNote: "reverse_charged" })).ok);
  assert.deepEqual((await listInvoiceLines(id)).map((line) => String(line.vatNote)).sort(), ["exempt", "null", "reverse_charged"]);
  assert.deepEqual(await moneyOf(id), [38_000, 7_560, 45_560, 2100]);
});

test("a cost taken off a draft can be billed again, and a line of hours stays", async () => {
  const { actor, chef, client, bill } = await clientWithHours([5, 20]);
  await passOn(chef.id, client.id);
  const invoice = await invoiceOf(await bill(1, 10));
  const [hours, cost] = await listInvoiceLines(invoice.id);
  assert.deepEqual([hours!.removable, cost!.removable], [false, true]);
  assert.equal((await deleteInvoiceLine({ lineId: hours!.id, userId: actor.id })).ok, false);

  assert.deepEqual(await deleteInvoiceLine({ lineId: cost!.id, userId: actor.id }), { ok: true, freedCost: true });
  assert.deepEqual(await moneyOf(invoice.id), [36_000, 7_560, 43_560, 2100]);
  assert.equal((await invoiceOf(await bill(20, 31))).subtotalCents, 37_500);
});

test("a line that is added or taken off while somebody issues the invoice is refused", async (t) => {
  const { actor, chef, client, bill } = await clientWithHours([5]);
  await fillCompany();
  await db.update(clients).set({ address: "Kade 2", city: "Teststad" }).where(eq(clients.id, client.id));
  await passOn(chef.id, client.id);
  const { id } = await invoiceOf(await bill(1, 31));
  const before = await listInvoiceLines(id);

  justBeforeWriting(t, () => issueInvoice({ invoiceId: id, actorUserId: actor.id }));
  const late = await addInvoiceLine({ invoiceId: id, kind: "fee", description: "Extra", amountCents: 1000, userId: actor.id });
  assert.match(late.ok ? "" : late.error, /^Er is niets veranderd: deze factuur is geen concept meer/);
  assert.equal((await deleteInvoiceLine({ lineId: before.at(-1)!.id, userId: actor.id })).ok, false);
  assert.deepEqual(await listInvoiceLines(id), before);
  assert.deepEqual(await moneyOf(id), [37_500, 7_875, 45_375, 2100]);
});

test("costs to pass on are billed when no hours are left", async () => {
  const { client, chef, bill } = await clientWithHours([5]);
  await bill(1, 10);
  await passOn(chef.id, client.id);
  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 1500);
});

test("a client with only a parking receipt is on the list, and its button makes the invoice", async () => {
  const actor = await signIn({ role: "owner" });
  const [chef, client] = [await makeChef(), await makeClient()];
  await passOn(chef.id, client.id);
  const [waiting] = await getUnbilledByClient();
  assert.deepEqual([waiting!.clientId, waiting!.hoursCount, waiting!.costsCount, waiting!.totalCents], [client.id, 0, 1, 1500]);
  assert.match(await read(await InvoicesPage({ searchParams: Promise.resolve({}) })), /€ 15,00 excl\. btw wacht op een factuur .*1 kostenpost € 15,00 Maak factuur/);

  const made = await generateInvoiceForPeriod({
    clientId: client.id,
    periodStart: new Date(waiting!.oldestShiftDate),
    periodEnd: new Date(waiting!.newestShiftDate),
    actorUserId: actor.id,
  });
  assert.deepEqual(await moneyOf((await invoiceOf(made)).id), [1500, 315, 1815, 2100]);
  assert.deepEqual(await getUnbilledByClient(), []);
});

/* ----- corrections ---------------------------------------------------------- */

/** Half an hour less: from 8:00 to 7:30, so 22.50 euro less for the client. */
const halfHourLess = (hoursId: string, v: Partial<typeof shiftHourCorrections.$inferInsert> = {}) =>
  db.insert(shiftHourCorrections).values({
    originalShiftHoursId: hoursId, correctionType: "time_change", reason: "Eerder klaar", status: "approved",
    deltaWorkedMinutes: -30, deltaChefAmountCents: -1400, deltaClientAmountCents: -2250, newWorkedMinutes: 450, newClientRateCents: 4500, ...v,
  });

test("a correction of hours that are billed comes on the next invoice, once", async () => {
  const { chef, actor, client, bill, hours } = await clientWithHours([5, 20]);
  await fillCompany();
  await db.update(clients).set({ address: "Kade 2", city: "Teststad" }).where(eq(clients.id, client.id));
  const first = await invoiceOf(await bill(1, 10));
  const issued = await issueInvoice({ invoiceId: first.id, actorUserId: actor.id });
  assert.ok(issued.ok);
  await halfHourLess(hours[0]!.id);
  // Nobody has agreed to this one yet.
  await halfHourLess(hours[0]!.id, { status: "pending", deltaClientAmountCents: -9_999 });
  const [waiting] = await getUnbilledByClient();
  assert.deepEqual([waiting!.hoursCount, waiting!.correctionsCount, waiting!.totalCents], [1, 1, 33_750]);

  const next = await invoiceOf(await bill(11, 31));
  assert.equal(next.subtotalCents, 33_750);
  const line = (await listInvoiceLines(next.id)).at(-1)!;
  assert.equal(line.description, `Correctie op factuur ${issued.invoice.number} – ${chef.fullName}, 5 oktober, van 8:00 naar 7:30 uur`);
  assert.deepEqual([line.kind, line.amountCents, line.removable], ["other", -2250, false]);
  assert.deepEqual(await getUnbilledByClient(), []);
  assert.deepEqual(await moneyOf(first.id), [36_000, 7_560, 43_560, 2100]);

  // The draft goes: the correction waits again.
  assert.ok((await voidInvoice({ invoiceId: next.id, actorUserId: actor.id })).ok);
  assert.equal((await getUnbilledByClient())[0]!.totalCents, 33_750);
});

test("a correction that lapses with its hours while the invoice is being made is not on it", async (t) => {
  const { actor, bill, hours } = await clientWithHours([5, 20]);
  const first = await invoiceOf(await bill(1, 10));
  await halfHourLess(hours[0]!.id, { deltaClientAmountCents: 2_250 });
  justBeforeWriting(t, async () => {
    assert.ok((await voidInvoice({ invoiceId: first.id, actorUserId: actor.id })).ok);
    assert.ok((await voidHours({ hoursId: hours[0]!.id, actorUserId: actor.id, reason: "No-show" })).ok);
  });
  assert.equal((await invoiceOf(await bill(11, 31))).subtotalCents, 36_000);
  assert.deepEqual(await getUnbilledByClient(), []);
});

test("hours that are not billed yet come with their correction on the same invoice", async () => {
  const { bill, hours } = await clientWithHours([5, 20]);
  await halfHourLess(hours[1]!.id, { deltaWorkedMinutes: 0, newWorkedMinutes: 480, deltaClientAmountCents: 800, newClientRateCents: 4600 });
  // The hours of the 20th are not in this period, so their correction is not either.
  assert.equal((await invoiceOf(await bill(1, 10))).subtotalCents, 36_000);
  const later = await invoiceOf(await bill(11, 31));
  assert.equal(later.subtotalCents, 36_800);
  assert.match((await listInvoiceLines(later.id)).at(-1)!.description.replace(/\u00a0/g, " "), /^Correctie – .*, 20 oktober, tarief van € 45,00 naar € 46,00$/);
});

test("a second correction names the rate that the first one made of it", async () => {
  const { bill, hours } = await clientWithHours([5]);
  const rate = (newClientRateCents: number, createdAt: string) =>
    halfHourLess(hours[0]!.id, {
      correctionType: "rate_change", deltaWorkedMinutes: 0, newWorkedMinutes: 480, deltaClientAmountCents: 800,
      newClientRateCents, createdAt: new Date(createdAt),
    });
  await rate(4600, "2026-10-20T10:00:00Z");
  await rate(4700, "2026-10-20T10:00:01Z");
  const { id } = await invoiceOf(await bill(1, 31));
  const says = (await listInvoiceLines(id)).slice(1).map((line) => line.description.replace(/\u00a0/g, " ").replace(/^.*oktober, /, ""));
  assert.deepEqual(says, ["tarief van € 45,00 naar € 46,00", "tarief van € 46,00 naar € 47,00"]);
  assert.equal((await moneyOf(id))[0], 37_600);
});

test("with nothing to bill but a correction downwards there is no invoice below zero, and the page says what to do", async () => {
  await signIn({ role: "owner" });
  const { client, bill, hours } = await clientWithHours([5]);
  const first = await invoiceOf(await bill(1, 10));
  await db.update(invoices).set({ status: "sent", number: "2026-0001" }).where(eq(invoices.id, first.id));
  await halfHourLess(hours[0]!.id);
  const [waiting] = await getUnbilledByClient();
  assert.equal(waiting!.totalCents, -2250);
  assert.deepEqual(await bill(5, 5), { ok: false, error: "below_zero" });
  assert.equal((await db.select().from(invoices)).length, 1);

  const to = await redirectOf(generateInvoiceAction(form({ clientId: client.id, periodStart: "2026-10-05", periodEnd: "2026-10-05" })));
  const { err } = Object.fromEntries(new URL(to, "https://app.test.invalid").searchParams);
  const page = await InvoicesPage({ searchParams: Promise.resolve({ err }) });
  assert.match(await read(page), /onder nul.*maak een creditfactuur.*1 correctie · 5 okt.*Dit komt onder nul uit/);
});

test("hours that were corrected to zero give no invoice of nothing, and the page says why", async () => {
  await signIn({ role: "owner" });
  const { client, bill, hours } = await clientWithHours([5, 20]);
  await halfHourLess(hours[0]!.id, { deltaWorkedMinutes: -480, deltaClientAmountCents: -36_000, newWorkedMinutes: 0 });
  assert.deepEqual(await bill(1, 10), { ok: false, error: "zero" });
  const made = () => redirectOf(generateInvoiceAction(form({ clientId: client.id, periodStart: "2026-10-01", periodEnd: "2026-10-10" })));
  const { err } = Object.fromEntries(new URL(await made(), "https://app.test.invalid").searchParams);
  assert.match(await read(await InvoicesPage({ searchParams: Promise.resolve({ err }) })), /Er is geen factuur gemaakt: het telt op tot nul euro/);
  assert.deepEqual(await db.select().from(invoices), []);

  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, hours[1]!.id));
  const list = await InvoicesPage({ searchParams: Promise.resolve({}) });
  assert.match(await read(list), /1 dienst · 1 correctie .*Dit telt op tot nul euro, dus er komt geen factuur\./);
  // Together with something to bill it comes along.
  await db.update(shiftHours).set({ status: "admin_approved" });
  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 36_000);
  assert.deepEqual(await getUnbilledByClient(), []);
});

/* ----- the order number of the client --------------------------------------- */

const withOrderNumbers = async (numbers: (string | null)[]) => {
  const work = await clientWithHours(numbers.map((_, i) => i + 1));
  for (const [i, clientReference] of numbers.entries()) {
    await db.update(shifts).set({ clientReference }).where(eq(shifts.id, work.hours[i]!.shiftId));
  }
  return work;
};
const workLines = async (id: string) => (await listInvoiceLines(id)).map((line) => line.description.replace(/^.*2026/, ""));

test("one order number on every shift is the order number of the invoice", async () => {
  const { bill } = await withOrderNumbers(["PO-1", " PO-1 "]);
  const invoice = await invoiceOf(await bill(1, 31));
  assert.equal(invoice.clientReference, "PO-1");
  assert.deepEqual(await workLines(invoice.id), ["", ""]);
});

test("different order numbers stand on the lines of their shifts, also when the second one comes later", async () => {
  // Pasted with a line end in it, which the subject of a mail cannot have.
  const { bill, hours } = await withOrderNumbers(["PO-1", "PO-2\n A", null]);
  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, hours[1]!.id));
  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, hours[2]!.id));
  const invoice = await invoiceOf(await bill(1, 31));
  assert.equal(invoice.clientReference, "PO-1");
  await db.update(shiftHours).set({ status: "admin_approved" });
  const more = await invoiceOf(await bill(1, 31));
  assert.deepEqual([more.id, more.clientReference], [invoice.id, null]);
  assert.deepEqual(await workLines(invoice.id), [", ordernummer PO-1", ", ordernummer PO-2 A", ""]);
});

test("an order number that the office typed on the draft stays when hours are added", async () => {
  const { actor, bill, hours } = await withOrderNumbers(["PO-1", "PO-1"]);
  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, hours[1]!.id));
  const invoice = await invoiceOf(await bill(1, 31));
  assert.deepEqual(await setOrderNumber({ invoiceId: invoice.id, typed: " K-9 ", userId: actor.id }), { ok: true });
  await db.update(shiftHours).set({ status: "admin_approved" });
  assert.equal((await invoiceOf(await bill(1, 31))).clientReference, "K-9");
});

test("an order number that the office took off the draft stays off, and one nobody filled in comes with the hours", async () => {
  const { actor, bill, hours } = await withOrderNumbers(["PO-1", "PO-1", "PO-1"]);
  const waits = (i: number) => db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, hours[i]!.id));
  const agreed = (i: number) => db.update(shiftHours).set({ status: "admin_approved" }).where(eq(shiftHours.id, hours[i]!.id));
  await waits(1);
  await waits(2);
  const invoice = await invoiceOf(await bill(1, 31));
  const save = (typed: string) => setOrderNumber({ invoiceId: invoice.id, typed, userId: actor.id });
  assert.deepEqual(await save(""), { ok: true });
  await agreed(1);
  assert.equal((await invoiceOf(await bill(1, 31))).clientReference || null, null);
  assert.deepEqual(await workLines(invoice.id), ["", ""], "nor on the lines");

  await db.update(invoices).set({ clientReference: null });
  assert.deepEqual(await save(" "), { ok: true });
  await agreed(2);
  assert.equal((await invoiceOf(await bill(1, 31))).clientReference, "PO-1");
});

test("the weekly mail counts unbilled hours until they are on an invoice", async () => {
  const { bill, hours } = await clientWithHours([5, 20], { status: "exported" });
  await bill(1, 10);
  assert.equal(hours.length, 2);

  assert.match(await weeklyMail(), /Te factureren: €360,00 aan goedgekeurde uren en kosten/);
});

test("the weekly mail has the same amount as the list: hours, receipts and corrections", async () => {
  const { chef, client, bill, hours } = await clientWithHours([5, 20, 28]);
  // These are billed with the hours of the 5th, so they wait no longer.
  await passOn(chef.id, client.id);
  await halfHourLess(hours[0]!.id);
  assert.equal((await invoiceOf(await bill(1, 10))).subtotalCents, 36_000 + 1500 - 2250);
  await passOn(chef.id, client.id);
  await db.insert(chefExpenseClaims).values([
    // Not for the client, not decided yet, and without an amount for the client.
    { chefId: chef.id, category: "parkeren", amountCents: 1000, sellAmountCents: 1500, status: "approved" },
    { chefId: chef.id, clientId: client.id, category: "parkeren", amountCents: 1000, sellAmountCents: 1500, status: "pending" },
    { chefId: chef.id, clientId: client.id, category: "parkeren", amountCents: 1000, status: "approved" },
  ]);
  await halfHourLess(hours[0]!.id);
  await halfHourLess(hours[1]!.id);
  await halfHourLess(hours[2]!.id, { status: "rejected" });
  const [waiting] = await getUnbilledByClient();
  assert.equal(waiting!.totalCents, 2 * 36_000 + 1500 - 2 * 2250);
  assert.match(await weeklyMail(), /Te factureren: €690,00 /);
});
