/**
 * What an invoice adds up to: the one way, for the page, the mail, the file and the books. Pure.
 *
 * Whole cents. The lines are added up per VAT rate first, and the VAT is rounded once per rate:
 * rounded per line, ten equal lines end a cent away from the same work on one line.
 */

/** Why a line has no VAT. Two different reasons, and an invoice has to name the right one. */
export type VatNote = "reverse_charged" | "exempt";

export type InvoiceAmount = { amountCents: number; vatRateBps: number; vatNote?: VatNote | null };

export type VatGroup = {
  vatRateBps: number;
  vatNote: VatNote | null;
  /** Without VAT. */
  baseCents: number;
  vatCents: number;
};

export type InvoiceTotals = {
  subtotalCents: number;
  vatCents: number;
  totalCents: number;
  /** Highest rate first. The groups add up to the totals. */
  perRate: VatGroup[];
};

/** To whole cents, half away from zero: what is taken back is as much as what was charged. */
function roundCents(cents: number): number {
  // Without the zero at the end, -0.2 becomes -0, which shows as "€ -0,00".
  return Math.sign(cents) * Math.round(Math.abs(cents)) + 0;
}

const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);

export function invoiceTotals(lines: InvoiceAmount[]): InvoiceTotals {
  const groups = new Map<string, VatGroup>();
  for (const { amountCents, vatRateBps, vatNote = null } of lines) {
    const key = `${vatRateBps}:${vatNote ?? ""}`;
    const group = groups.get(key) ?? { vatRateBps, vatNote, baseCents: 0, vatCents: 0 };
    group.baseCents += amountCents;
    groups.set(key, group);
  }
  const perRate = [...groups.values()]
    .map((group) => ({ ...group, vatCents: roundCents((group.baseCents * group.vatRateBps) / 10_000) }))
    .sort((a, b) => b.vatRateBps - a.vatRateBps || String(a.vatNote).localeCompare(String(b.vatNote)));

  const subtotalCents = sum(perRate.map((group) => group.baseCents));
  const vatCents = sum(perRate.map((group) => group.vatCents));
  return { subtotalCents, vatCents, totalCents: subtotalCents + vatCents, perRate };
}

/**
 * The totals as the row of an invoice holds them. That row has room for one rate: the one with the
 * most money. Whoever needs all rates reads `perRate`.
 */
export function totalsForRow(lines: InvoiceAmount[]) {
  const { perRate, ...totals } = invoiceTotals(lines);
  const main = [...perRate].sort((a, b) => Math.abs(b.baseCents) - Math.abs(a.baseCents))[0];
  return { ...totals, vatRateBps: main?.vatRateBps ?? 2100 };
}
