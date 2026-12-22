/** Billing hours to the client: every approved hour once, whatever payroll did with it. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefExpenseClaims, invoiceLines, invoices, shiftHours } from "@/lib/db/schema";
import { voidHours } from "@/lib/domain/hours-admin";
import { listInvoiceLines } from "@/lib/domain/invoice-lines";
import {
  generateInvoiceForPeriod,
  getUnbilledHoursByClient,
  markInvoicePaid,
  voidInvoice,
} from "@/lib/domain/invoicing";

import { useDatabase } from "../_support/db";
import { makeClient, makeChef, makeHours, makePlacement, makeShift, makeUser } from "../_support/factories";
import { mails, transaction } from "../_support/preload";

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

/** Do `other` after an invoice has read what to bill and before it writes its lines. */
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

test("a paid invoice keeps its hours", async () => {
  const { actor, bill } = await clientWithHours([5]);
  const invoice = await invoiceOf(await bill(1, 31));
  await db.update(invoices).set({ status: "sent" }).where(eq(invoices.id, invoice.id));
  await markInvoicePaid({ invoiceId: invoice.id, actorUserId: actor.id });
  assert.equal((await voidInvoice({ invoiceId: invoice.id, actorUserId: actor.id })).ok, false);
  assert.deepEqual(await getUnbilledHoursByClient(), []);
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
