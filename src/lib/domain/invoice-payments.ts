/**
 * Payments of clients: in parts, in full, too much, and back to the client.
 *
 * A payment is added, and a mistake is taken back. Never changed and never deleted, so what somebody
 * entered on a day can always be read back. What is open after it comes from `invoice-balance.ts`.
 *
 * Every change locks the invoice first. `seenOpenCents` is what the screen of the person said was open:
 * a second click on the same screen, or a colleague who was first, finds another amount and books
 * nothing.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { invoicePayments, invoices, users } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { balanceOf, type InvoiceBalance } from "@/lib/domain/invoice-balance";
import { amsterdamDayKey, amsterdamMidnightUtc, parseDutchDateTime } from "@/lib/dutch-time";

type Invoice = typeof invoices.$inferSelect;

/** The statuses of an invoice that the client has. */
const PAYABLE: Invoice["status"][] = ["sent", "paid"];

export type PaymentRefusal =
  /** Not sent yet, cancelled, or a credit invoice. */
  | "not_payable"
  /** Another amount is open than on the screen. */
  | "changed"
  | "nothing_open"
  | "no_amount"
  | "wrong_day"
  /** More than is open. Goes through with `moreIsRight`. */
  | "too_much"
  /** Money that goes back says why. */
  | "no_note"
  /** More would go back than ever came in. */
  | "too_much_back";

export type PaymentResult = { ok: true; paymentId: string; paid: boolean; openCents: number } | { ok: false; error: PaymentRefusal };

/**
 * Puts the status of an invoice in line with what is open: paid as soon as money came in and nothing is
 * open any more. Credited without any money coming in is not paid. Lock the invoice first.
 */
export async function settle(invoiceId: string, tx: TxConn): Promise<InvoiceBalance & { paid: boolean }> {
  const balance = await balanceOf(invoiceId, tx);
  const paid = balance.openCents <= 0 && balance.receivedCents > 0;
  const [last] = await tx
    .select({ day: sql<string | null>`max(${invoicePayments.receivedOn})::text` })
    .from(invoicePayments)
    .where(and(eq(invoicePayments.invoiceId, invoiceId), isNull(invoicePayments.reversedAt)));
  await tx
    .update(invoices)
    .set({
      status: paid ? "paid" : "sent",
      paidAt: paid && last?.day ? amsterdamMidnightUtc(last.day) : null,
      updatedAt: new Date(),
    })
    // Paid stays paid, with the day it had.
    .where(and(eq(invoices.id, invoiceId), inArray(invoices.status, paid ? ["sent"] : PAYABLE)));
  return { ...balance, paid };
}

type Received = {
  invoiceId: string;
  /** The day it came in, "2026-10-31". Not later than today. */
  receivedOn: string;
  note?: string;
  seenOpenCents?: number;
  actorUserId: string;
};

/** One payment. `amountOf` decides how much, now that nobody else can change the invoice. */
async function book(args: Received, amountOf: (now: InvoiceBalance) => number | PaymentRefusal): Promise<PaymentResult> {
  const { invoiceId, receivedOn, seenOpenCents, actorUserId } = args;
  // "26" typed as the year is the year 26.
  const isDay = parseDutchDateTime(receivedOn, "12:00") !== null && receivedOn >= "2000-01-01";
  if (!isDay || receivedOn > amsterdamDayKey(new Date())) return { ok: false, error: "wrong_day" };
  const stamp = await stampFromRequest({
    userId: actorUserId,
    action: "invoices.payment_added",
    resource: "invoices",
    resourceId: invoiceId,
    after: {},
  });
  return withTx<PaymentResult>(async (tx) => {
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!invoice || !PAYABLE.includes(invoice.status)) return { ok: false, error: "not_payable" };
    const balance = await balanceOf(invoiceId, tx);
    if (seenOpenCents !== undefined && seenOpenCents !== balance.openCents) return { ok: false, error: "changed" };
    const amountCents = amountOf(balance);
    if (typeof amountCents === "string") return { ok: false, error: amountCents };

    await keepEarlierPayment(invoice, tx);
    const [payment] = await tx
      .insert(invoicePayments)
      .values({ invoiceId, amountCents, receivedOn, note: args.note?.trim() || null, createdBy: actorUserId })
      .returning({ id: invoicePayments.id });
    const now = await settle(invoiceId, tx);
    const after = { paymentId: payment!.id, amountCents, receivedOn, openCents: now.openCents };
    await recordAuditCore({ ...stamp, after: { ...(stamp.after as object), ...after } }, tx);
    return { ok: true, paymentId: payment!.id, paid: now.paid, openCents: now.openCents };
  });
}

/**
 * An invoice that was paid before payments were kept counts as paid in full as long as it has no
 * payments. Before the first one is added, that money gets a payment of its own.
 */
async function keepEarlierPayment(invoice: Invoice, tx: TxConn): Promise<void> {
  if (invoice.status !== "paid" || invoice.totalCents === 0) return;
  const [known] = await tx.select({ id: invoicePayments.id }).from(invoicePayments).where(eq(invoicePayments.invoiceId, invoice.id)).limit(1);
  if (known) return;
  await tx.insert(invoicePayments).values({
    invoiceId: invoice.id,
    amountCents: invoice.totalCents,
    receivedOn: amsterdamDayKey(invoice.paidAt ?? invoice.updatedAt),
    note: "Stond al op betaald",
  });
}

/**
 * Money that came in, or that went back to the client (below zero). `moreIsRight`: the person knows
 * that it is more than what is open.
 */
export async function registerPayment(args: Received & { amountCents: number; moreIsRight?: boolean }): Promise<PaymentResult> {
  const { amountCents, moreIsRight, note } = args;
  if (!Number.isInteger(amountCents) || amountCents === 0) return { ok: false, error: "no_amount" };
  if (amountCents < 0 && !note?.trim()) return { ok: false, error: "no_note" };
  return book(args, ({ openCents, receivedCents }) => {
    // Otherwise a wrong minus makes the client owe more than the invoice asks.
    if (amountCents < 0) return receivedCents + amountCents < 0 ? "too_much_back" : amountCents;
    return amountCents > openCents && !moreIsRight ? "too_much" : amountCents;
  });
}

/** Everything that is open came in. The day is today when nobody gives one. */
export async function markInvoicePaid(args: Omit<Received, "receivedOn" | "note"> & { receivedOn?: string }): Promise<PaymentResult> {
  const receivedOn = args.receivedOn ?? amsterdamDayKey(new Date());
  return book({ ...args, receivedOn }, ({ openCents }) => (openCents > 0 ? openCents : "nothing_open"));
}

/**
 * Takes a payment back that was entered by mistake. The amount is open again. `paid_back`: a part of this
 * money went back to the client, so that has to be taken back first.
 */
export async function reversePayment(args: {
  paymentId: string;
  actorUserId: string;
}): Promise<{ ok: true; invoiceId: string; openCents: number } | { ok: false; error: "gone" | "paid_back" }> {
  const { paymentId, actorUserId } = args;
  const [payment] = await db.select().from(invoicePayments).where(eq(invoicePayments.id, paymentId));
  if (!payment) return { ok: false, error: "gone" };
  const { invoiceId, amountCents, receivedOn } = payment;
  const stamp = await stampFromRequest({
    userId: actorUserId,
    action: "invoices.payment_reversed",
    resource: "invoices",
    resourceId: invoiceId,
    after: {},
  });
  return withTx<Awaited<ReturnType<typeof reversePayment>>>(async (tx) => {
    await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    const stillCounts = and(eq(invoicePayments.id, paymentId), isNull(invoicePayments.reversedAt));
    const [counts] = await tx.select({ id: invoicePayments.id }).from(invoicePayments).where(stillCounts);
    if (!counts) return { ok: false, error: "gone" };
    const { receivedCents } = await balanceOf(invoiceId, tx);
    if (amountCents > 0 && receivedCents < amountCents) return { ok: false, error: "paid_back" };
    await tx.update(invoicePayments).set({ reversedAt: new Date(), reversedBy: actorUserId }).where(stillCounts);
    const { openCents } = await settle(invoiceId, tx);
    await recordAuditCore({ ...stamp, after: { ...(stamp.after as object), paymentId, amountCents, receivedOn, openCents } }, tx);
    return { ok: true, invoiceId, openCents };
  });
}

/** The payments of an invoice for the office, also the ones that were taken back. By day. */
export async function listPayments(invoiceId: string) {
  return db
    .select({
      id: invoicePayments.id,
      amountCents: invoicePayments.amountCents,
      receivedOn: invoicePayments.receivedOn,
      note: invoicePayments.note,
      enteredBy: users.name,
      reversedAt: invoicePayments.reversedAt,
    })
    .from(invoicePayments)
    .leftJoin(users, eq(users.id, invoicePayments.createdBy))
    .where(eq(invoicePayments.invoiceId, invoiceId))
    .orderBy(asc(invoicePayments.receivedOn), asc(invoicePayments.createdAt), asc(invoicePayments.id));
}
