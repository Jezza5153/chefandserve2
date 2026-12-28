/** One invoice for the assistant, with the ids that `invoices.change` needs. */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, invoices } from "@/lib/db/schema";
import { balanceOf } from "@/lib/domain/invoice-balance";
import { detailsForIssue } from "@/lib/domain/invoice-issue";
import { type FactuurRegel, listInvoiceLines } from "@/lib/domain/invoice-lines";
import { listPayments } from "@/lib/domain/invoice-payments";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { invoiceStatusView, shownInvoiceNumber } from "@/lib/invoice-labels";

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** What a chef typed with a cost stays out: "Reiskosten — tekst van de chef (Naam)" is "Reiskosten (Naam)". */
export const withoutChefText = ({ kind, description, handmatig }: Pick<FactuurRegel, "kind" | "description" | "handmatig">): string =>
  kind === "expense" && !handmatig ? description.replace(/ — [^]*(?= \([^()]*\)$)/, "") : description;

/** By its id or its number. Null: there is no such invoice. */
export async function invoiceDetail(idOrNumber: string) {
  const text = idOrNumber.trim();
  const [found] = await db
    .select({ invoice: invoices, client: clients.companyName })
    .from(invoices)
    .innerJoin(clients, eq(clients.id, invoices.clientId))
    .where(ID.test(text) ? eq(invoices.id, text) : eq(invoices.number, text));
  if (!found) return null;
  const { invoice, client } = found;
  const [balance, lines, payments] = await Promise.all([balanceOf(invoice.id), listInvoiceLines(invoice.id), listPayments(invoice.id)]);
  const isDraft = invoice.status === "draft" && !invoice.issuedAt;
  const view = invoiceStatusView(invoice.status, "admin", {
    issued: invoice.issuedAt !== null,
    isCredit: invoice.creditsInvoiceId !== null,
    balance,
    disputed: invoice.disputedAt !== null,
  });
  return {
    invoiceId: invoice.id,
    clientId: invoice.clientId,
    number: shownInvoiceNumber(invoice.number),
    client,
    status: view.label,
    next: view.next,
    subtotalCents: invoice.subtotalCents,
    totalCents: invoice.totalCents,
    ...(isDraft
      ? { missing: (await detailsForIssue(invoice)).missing.map((m) => m.what) }
      : { openCents: balance.openCents, dueDate: invoice.dueDate.toISOString().slice(0, 10), sentOn: invoice.sentAt && amsterdamDayKey(invoice.sentAt) }),
    ...(invoice.remindersPausedUntil && { remindersPausedUntil: invoice.remindersPausedUntil }),
    lines: lines.map((line) => ({
      lineId: line.id,
      kind: line.soortLabel,
      description: withoutChefText(line),
      amountCents: line.amountCents,
      ...(isDraft && { mayGo: line.removable }),
    })),
    payments: payments.map((p) => ({ paymentId: p.id, amountCents: p.amountCents, receivedOn: p.receivedOn, ...(p.reversedAt && { takenBack: true }) })),
  };
}
