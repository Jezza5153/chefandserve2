/**
 * Receivables: how much is outstanding, and — the part that was missing — how OLD it is.
 *
 * `invoices.dueDate` was written on every invoice and then never compared to today. Four
 * surfaces printed it as a date and none of them marked anything overdue, so the owner
 * could see "er staat € X uit" but never "de € 4.200 van hotel Y ligt er 76 dagen".
 * Chasing the oldest invoice first is the whole job of a debiteurenlijst; a list sorted by
 * issue date is not that.
 *
 * A second, quieter bug this replaces: the invoices page computed its outstanding total by
 * summing the 100 rows it had just fetched for display, filtered by whatever status the
 * user had selected. Filter to "paid" and outstanding read € 0 while the money was still
 * out there. Totals belong in a query over every invoice, never over a page of them.
 *
 * Everything here counts what is still open on an invoice the klant has (`invoice-balance.ts`), so
 * after payments and credit invoices. An invoice the klant does not agree with is money that is
 * outstanding too, but nobody chases it: it stands apart from the ladder, in its own total.
 */
import { asc, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, invoices } from "@/lib/db/schema";
import { balance, isOutstanding } from "@/lib/domain/invoice-balance";
import { amsterdamDayKey, daysBetweenKeys } from "@/lib/dutch-time";

/** The standard ageing ladder; `niet_vervallen` is money owed but not yet late. */
export type OuderdomsBak = "niet_vervallen" | "1-30" | "31-60" | "61-90" | "90+";

export const OUDERDOM_LABEL: Record<OuderdomsBak, string> = {
  niet_vervallen: "nog niet vervallen",
  "1-30": "1–30 dagen te laat",
  "31-60": "31–60 dagen te laat",
  "61-90": "61–90 dagen te laat",
  "90+": "meer dan 90 dagen te laat",
};

export type OpenstaandeFactuur = {
  id: string;
  nummer: string;
  klant: string;
  clientId: string;
  /** What is still open, not what the invoice was for. */
  bedragCents: number;
  vervaldatum: string;
  /** Whole days past the due date; 0 or negative means not late yet. */
  dagenTeLaat: number;
  bak: OuderdomsBak;
};

export type DebiteurenOuderdom = {
  /** Every invoice with something open, not a page of them: the ladder and what is in dispute together. */
  openCents: number;
  openAantal: number;
  teLaatCents: number;
  teLaatAantal: number;
  bakken: { bak: OuderdomsBak; label: string; cents: number; aantal: number }[];
  /** Invoices the klant does not agree with, oldest first. Not in the ladder and not too late. */
  inOverleg: { cents: number; aantal: number; facturen: OpenstaandeFactuur[] };
  /** The worst offenders, oldest first — the call list. */
  oudste: OpenstaandeFactuur[];
};

/**
 * Days between the due date (a calendar day) and today in the Netherlands.
 *
 * Both sides are a date first. Without that, an invoice due today at 00:00 is
 * "0.9 days late" by lunchtime and rounds into the 1–30 bucket, so a klant gets chased on
 * the very day they were given to pay.
 */
export function dagenTeLaat(vervaldatum: Date | string, nu: Date): number {
  return daysBetweenKeys(new Date(vervaldatum).toISOString().slice(0, 10), amsterdamDayKey(nu));
}

export function bakVoor(dagen: number): OuderdomsBak {
  if (dagen <= 0) return "niet_vervallen";
  if (dagen <= 30) return "1-30";
  if (dagen <= 60) return "31-60";
  if (dagen <= 90) return "61-90";
  return "90+";
}

const LEGE_BAKKEN: OuderdomsBak[] = ["niet_vervallen", "1-30", "31-60", "61-90", "90+"];

const optellen = (facturen: OpenstaandeFactuur[]) => ({
  cents: facturen.reduce((som, f) => som + f.bedragCents, 0),
  aantal: facturen.length,
});

/** The full receivables picture. `nu` is injectable so the smoke can pin a date. */
export async function getDebiteurenOuderdom(nu: Date = new Date(), topN = 10): Promise<DebiteurenOuderdom> {
  const rows = await db
    .select({
      id: invoices.id,
      nummer: invoices.number,
      clientId: invoices.clientId,
      klant: clients.companyName,
      bedragCents: balance.openCents,
      vervaldatum: invoices.dueDate,
      disputedAt: invoices.disputedAt,
    })
    .from(invoices)
    .innerJoin(clients, eq(clients.id, invoices.clientId))
    .where(isOutstanding)
    .orderBy(asc(invoices.dueDate), asc(invoices.number));

  const facturen = (inOverleg: boolean) =>
    rows
      .filter((r) => (r.disputedAt !== null) === inOverleg)
      .map(({ id, nummer, clientId, klant, bedragCents, vervaldatum }): OpenstaandeFactuur => {
        const dagen = dagenTeLaat(vervaldatum, nu);
        const dag = vervaldatum.toISOString().slice(0, 10);
        return { id, nummer, clientId, klant, bedragCents, vervaldatum: dag, dagenTeLaat: dagen, bak: bakVoor(dagen) };
      });
  const teInnen = facturen(false);
  const inOverleg = facturen(true);
  const teLaat = teInnen.filter((f) => f.dagenTeLaat > 0);

  const alles = optellen([...teInnen, ...inOverleg]);
  const laat = optellen(teLaat);
  return {
    openCents: alles.cents,
    openAantal: alles.aantal,
    teLaatCents: laat.cents,
    teLaatAantal: laat.aantal,
    bakken: LEGE_BAKKEN.map((bak) => ({ bak, label: OUDERDOM_LABEL[bak], ...optellen(teInnen.filter((f) => f.bak === bak)) })),
    inOverleg: { ...optellen(inOverleg), facturen: inOverleg },
    oudste: teLaat.slice(0, topN),
  };
}

/** One line for a card or a chat answer. */
export function ouderdomSamenvatting(o: DebiteurenOuderdom): string {
  if (o.openAantal === 0) return "Er staat op dit moment niets open.";
  const euro = (c: number) => `€ ${(c / 100).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const overleg = o.inOverleg.aantal > 0 ? ` In overleg met de klant: ${euro(o.inOverleg.cents)}.` : "";
  if (o.teLaatAantal === 0) {
    const verder = overleg ? "de rest is nog niet vervallen" : "nog niets vervallen";
    return `${euro(o.openCents)} open over ${o.openAantal} ${o.openAantal === 1 ? "factuur" : "facturen"} — ${verder}.${overleg}`;
  }
  const ergste = o.oudste[0]!;
  return (
    `${euro(o.openCents)} open, waarvan ${euro(o.teLaatCents)} te laat ` +
    `(${o.teLaatAantal} ${o.teLaatAantal === 1 ? "factuur" : "facturen"}). ` +
    `Oudste: ${ergste.klant}, ${ergste.dagenTeLaat} dagen over de vervaldatum (${ergste.nummer}).${overleg}`
  );
}

/** Total outstanding across every invoice — the number the list page needs. */
export async function getOpenstaandTotaalCents(): Promise<number> {
  const [r] = await db
    .select({ cents: sql<number>`coalesce(sum(${balance.openCents}), 0)::int` })
    .from(invoices)
    .where(isOutstanding);
  return r!.cents;
}
