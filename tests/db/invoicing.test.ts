/** Billing hours to the client: every approved hour once, whatever payroll did with it. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefExpenseClaims, clients, invoiceLines, invoices, shiftHours } from "@/lib/db/schema";
import { voidHours } from "@/lib/domain/hours-admin";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { addInvoiceLine, deleteInvoiceLine, listInvoiceLines } from "@/lib/domain/invoice-lines";
import {
  generateInvoiceForPeriod,
  getUnbilledHoursByClient,
  markInvoicePaid,
  voidInvoice,
} from "@/lib/domain/invoicing";

import { useDatabase } from "../_support/db";
import { makeClient, makeChef, makeHours, makePlacement, makeShift, makeUser } from "../_support/factories";
import { mails, transaction } from "../_support/preload";
import { fillCompany } from "./_company";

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
  const [waiting] = await getUnbilledHoursByClient();
  assert.equal(waiting!.clientId, client.id);
  assert.equal(waiting!.hoursCount, 2);
  assert.equal(waiting!.totalCents, 72_000);

  assert.equal((await invoiceOf(await bill(1, 31))).subtotalCents, 72_000);
  assert.deepEqual(await getUnbilledHoursByClient(), []);
});

test("hours that are not approved are not billed", async () => {
  const { bill } = await clientWithHours([5], { status: "client_signed" });
  assert.deepEqual(await getUnbilledHoursByClient(), []);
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

test("hours approved after their period was billed stay on the list until another invoice has them", async () => {
  const { bill, hours } = await clientWithHours([5, 6]);
  const setLate = (status: "client_signed" | "admin_approved") =>
    db.update(shiftHours).set({ status }).where(eq(shiftHours.id, hours[1]!.id));
  await setLate("client_signed");
  const first = await invoiceOf(await bill(1, 31));
  await setLate("admin_approved");

  const again = await bill(1, 31);
  assert.ok(again.ok && again.status === "exists" && again.invoiceId === first.id);
  assert.equal((await getUnbilledHoursByClient())[0]!.hoursCount, 1);
  assert.equal((await invoiceOf(await bill(6, 6))).subtotalCents, 36_000);
  assert.deepEqual(await getUnbilledHoursByClient(), []);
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

  assert.deepEqual(await voidInvoice({ invoiceId: first.id, actorUserId: actor.id }), { ok: true });
  assert.deepEqual(await listInvoiceLines(first.id), before);
  const kept = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, first.id));
  assert.deepEqual(kept.map((l) => l.shiftHoursId).sort(), hours.map((h) => h.id).sort());
  assert.equal((await getUnbilledHoursByClient())[0]!.totalCents, 72_000);

  const second = await invoiceOf(await bill(1, 31));
  assert.notEqual(second.id, first.id);
  assert.equal(second.subtotalCents, 72_000);
  assert.deepEqual(await getUnbilledHoursByClient(), []);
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
    assert.deepEqual(await getUnbilledHoursByClient(), []);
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

test("the weekly mail counts unbilled hours until they are on an invoice", async () => {
  const { bill, hours } = await clientWithHours([5, 20], { status: "exported" });
  await bill(1, 10);
  assert.equal(hours.length, 2);

  const exit = process.exit;
  const done = new Promise<number | undefined>((resolve) => {
    process.exit = ((code?: number) => resolve(code)) as typeof process.exit;
  });
  try {
    await import("../../workers/weekly-digest");
    assert.equal(await done, 0);
  } finally {
    process.exit = exit;
  }
  assert.match(mails.at(-1)!.html, /Te factureren: <strong>€360,00<\/strong>/);
});
