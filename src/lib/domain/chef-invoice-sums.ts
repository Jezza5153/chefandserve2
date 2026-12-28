/**
 * What an invoice of a zzp chef asks, next to what was approved. Pure: the form in the browser counts
 * along with it, and the server decides with it.
 */
import { formatEuro } from "@/lib/hours-labels";

/** The highest VAT rate. */
const MAX_VAT_BPS = 2100;
/** Invoices round the VAT per line. */
const ROUNDING_CENTS = 10;
/** Shorter explains nothing to whoever reads it next year. */
const MIN_REASON = 5;

/** Why this cannot be the VAT on an invoice of this amount, or null. The amount includes the VAT. */
export function vatProblem(amountCents: number, vatCents: number): string | null {
  if (!Number.isSafeInteger(vatCents) || vatCents < 0) return "Vul de btw in als een bedrag van nul of hoger.";
  const most = Math.floor((amountCents * MAX_VAT_BPS) / (10_000 + MAX_VAT_BPS)) + ROUNDING_CENTS;
  if (vatCents <= most && vatCents < amountCents) return null;
  return `Dit is meer dan 21% btw. Op een factuur van ${formatEuro(amountCents)} zit hooguit ${formatEuro(most - ROUNDING_CENTS)} btw.`;
}

/** The VAT as a percentage of the amount without VAT: "21%", "8,7%". */
export function vatShare(amountCents: number, vatCents: number): string {
  const share = (vatCents / (amountCents - vatCents)) * 100;
  return `${share.toLocaleString("nl-NL", { maximumFractionDigits: 1 })}%`;
}

export type InvoiceCheck = {
  /** The invoice without VAT. */
  netCents: number;
  /** Above zero: the chef asks more than was approved. */
  differenceCents: number;
  /** Paying this needs a written reason. */
  needsReason: boolean;
};

export function checkInvoice(invoice: { amountCents: number; vatCents: number; expectedCents: number }): InvoiceCheck {
  const netCents = invoice.amountCents - invoice.vatCents;
  const differenceCents = netCents - invoice.expectedCents;
  return { netCents, differenceCents, needsReason: differenceCents > 0 };
}

export const isReason = (text: string | null | undefined): boolean => (text ?? "").trim().length >= MIN_REASON;
