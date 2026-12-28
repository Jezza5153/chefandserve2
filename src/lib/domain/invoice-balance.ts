/**
 * What is still open on an invoice. The only place that works it out: every page, mail, export, list
 * and tool reads it here.
 *
 *   open = what the invoice asks − its issued credit invoices − the payments nobody took back
 *
 * Below zero we owe the client. The invoice itself never changes, and a credit invoice counts from the
 * moment it is issued: a draft of one can still be thrown away.
 *
 * The pieces of SQL go into a query on `invoices` under its own name.
 */
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { invoices } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";

/** What credit invoices took off, as an amount above zero. */
const creditedCents = sql<number>`coalesce((
  select -sum(credit.total_cents) from invoices credit
  where credit.credits_invoice_id = invoices.id
    and (credit.status = 'credit' or (credit.status = 'draft' and credit.issued_at is not null))
), 0)::int`;

/** An invoice that was paid before payments were kept has none. It counts as paid in full. */
const receivedCents = sql<number>`(case
  when invoices.status = 'paid' and not exists (select 1 from invoice_payments p where p.invoice_id = invoices.id)
    then invoices.total_cents
  else coalesce((select sum(p.amount_cents) from invoice_payments p where p.invoice_id = invoices.id and p.reversed_at is null), 0)
end)::int`;

/** The three amounts as columns: `db.select({ id: invoices.id, ...balance }).from(invoices)`. */
export const balance = {
  creditedCents,
  receivedCents,
  openCents: sql<number>`(invoices.total_cents - ${creditedCents} - ${receivedCents})::int`,
};

export type InvoiceBalance = { [K in keyof typeof balance]: number };

/** The client has this invoice and still has to pay something on it. */
export const isOutstanding = and(eq(invoices.status, "sent"), sql`${balance.openCents} > 0`)!;

/** The balance of one invoice. Inside a transaction that changes it, lock the invoice first and pass `tx`. */
export async function balanceOf(invoiceId: string, conn: typeof db | TxConn = db): Promise<InvoiceBalance> {
  const [row] = await conn.select(balance).from(invoices).where(eq(invoices.id, invoiceId));
  if (!row) throw new Error("There is no such invoice");
  return row;
}
