/**
 * What stands on an invoice, in the order it is printed: the one text for the page, the PDF and the
 * mail. They only draw it. Pure.
 *
 *   const view = invoiceView(invoice, await listInvoiceLines(invoice.id));
 *   view.heading; // "Factuur 2026-0012"
 *   view.lines[0]; // { what: "Naam — Souschef", date: "28 juli 2026", hours: "7:30", price: "€ 45,00", … }
 *
 * On an issued invoice every amount comes from the invoice and its lines, never from hours, claims or
 * the client.
 */
import type { invoices } from "@/lib/db/schema";
import type { FactuurRegel } from "@/lib/domain/invoice-lines";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { isDraftNumber, vatLabel } from "@/lib/invoice-labels";
import { invoiceTotals } from "@/lib/invoice-totals";
import { percentTekst } from "@/lib/surcharges";

type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceToShow = Pick<
  InvoiceRow,
  | "number" | "status" | "issuedAt" | "creditsInvoiceId" | "clientReference"
  | "billToName" | "billToAddress" | "billToKvk" | "billToBtw" | "seller"
  | "periodStart" | "periodEnd" | "issueDate" | "dueDate"
  | "subtotalCents" | "vatCents" | "totalCents"
>;
export type LineToShow = Pick<
  FactuurRegel,
  "id" | "kind" | "description" | "shiftDate" | "workedMinutes" | "rateCents" | "amountCents" | "vatRateBps" | "vatNote"
>;

export type InvoiceFact = { label: string; value: string };
export type InvoiceViewLine = {
  id: string;
  what: string;
  date: string;
  hours: string;
  price: string;
  amount: string;
  /** Date, hours and price in one text, for where there is no room for columns. */
  detail: string;
  /** Only when the invoice has more than one VAT rate. */
  vat: string;
};
export type InvoiceView = {
  /** "Factuur 2026-0012", "Creditfactuur 2026-0015" or "Concept". */
  heading: string;
  /** Nobody has issued it yet: no number, no dates, and it can still change. */
  isDraft: boolean;
  isCredit: boolean;
  /** Missing on an invoice from before our details were kept on it. */
  seller: { name: string; lines: string[] } | null;
  billTo: { name: string; lines: string[] };
  facts: InvoiceFact[];
  lines: InvoiceViewLine[];
  /** What the lines add up to, with a row per VAT rate. */
  totals: InvoiceFact[];
  total: InvoiceFact;
  /** The same total, to send along with the button under it. */
  totalCents: number;
  /** How to pay. Empty on a credit invoice. */
  payment: InvoiceFact[];
  note: string;
};

/** The heads of the columns of the lines. */
export const LINE_COLUMNS = { what: "Omschrijving", date: "Datum", hours: "Uren", price: "Prijs", amount: "Bedrag" } as const;

const dayText = (d: Date) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
const present = (texts: (string | null | undefined | false)[]) => texts.filter((text): text is string => Boolean(text));

/** 450 is "7:30". */
export const clockHours = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** The text of a surcharge line: "Nachttoeslag 50% – Naam, 28 juli". `percentIn` reads the percentage back from it. */
export const surchargeText = (surcharge: { label: string; clientPctBps: number }, chefName: string, day: string) =>
  `${surcharge.label} ${percentTekst(surcharge.clientPctBps)} – ${chefName}, ${day}`;
const percentIn = (description: string) => /^.* (\d+(?:,\d+)?%) – /.exec(description)?.[1];

function lineView(line: LineToShow, showVat: boolean): InvoiceViewLine {
  const { description, workedMinutes, rateCents } = line;
  const date = line.shiftDate ? dayText(line.shiftDate) : "";
  const percent = line.kind === "surcharge" ? percentIn(description) : undefined;
  const hours = workedMinutes === null || rateCents === null ? "" : clockHours(workedMinutes);
  const price = rateCents === null ? "" : `${percent ? `${percent} van ` : ""}${formatEuro(rateCents)}`;
  return {
    id: line.id,
    // The date has its own place.
    what: date ? description.replace(` op ${date}`, "") : description,
    date,
    hours,
    price,
    amount: formatEuro(line.amountCents),
    detail: present([date, hours && `${hours} uur × ${price}`]).join(" · "),
    vat: showVat ? `Btw ${vatLabel(line)}` : "",
  };
}

/** `original`: on a credit invoice, the invoice it takes back. */
export function invoiceView(
  invoice: InvoiceToShow,
  lines: LineToShow[],
  original?: Pick<InvoiceRow, "number" | "issueDate"> | null,
): InvoiceView {
  const { seller } = invoice;
  const isDraft = invoice.status === "draft" && !invoice.issuedAt;
  const isCredit = invoice.status === "credit" || Boolean(invoice.creditsInvoiceId);
  // A draft from before numbers were given at issue has one already, and keeps it.
  const number = isDraftNumber(invoice.number) ? null : invoice.number;
  const isFinal = !isDraft && number !== null;
  const type = isCredit ? "Creditfactuur" : "Factuur";

  const fromLines = invoiceTotals(lines);
  // The amounts of a credit invoice are settled when it is made, also on its draft.
  const { subtotalCents, vatCents, totalCents } = isDraft && !isCredit ? fromLines : invoice;
  // An invoice from before one way of adding up can be a cent apart from its lines. What it says stays.
  const asSent = fromLines.subtotalCents === subtotalCents && fromLines.vatCents === vatCents;
  // So can a credit invoice that takes back the last of an invoice. That one still names its rates: the
  // first gets the cent, as in the export.
  const perRate = fromLines.perRate.map((group, i) => (i > 0 ? group : { ...group, vatCents: group.vatCents + vatCents - fromLines.vatCents }));

  return {
    heading: number ? `${type} ${number}` : isCredit ? "Concept van een creditfactuur" : "Concept",
    isDraft,
    isCredit,
    seller: seller && {
      name: seller.legalName,
      lines: present([
        seller.street,
        present([seller.postcode, seller.city]).join(" "),
        seller.kvk && `KvK-nummer ${seller.kvk}`,
        seller.btw && `Btw-nummer ${seller.btw}`,
      ]),
    },
    billTo: {
      name: invoice.billToName,
      lines: present([
        invoice.billToAddress,
        invoice.billToKvk && `KvK-nummer ${invoice.billToKvk}`,
        invoice.billToBtw && `Btw-nummer ${invoice.billToBtw}`,
      ]),
    },
    facts: [
      ...(number ? [{ label: "Factuurnummer", value: number }] : []),
      ...(original ? [{ label: "Bij factuur", value: `${original.number} van ${dayText(original.issueDate)}` }] : []),
      ...(invoice.clientReference ? [{ label: "Ordernummer", value: invoice.clientReference }] : []),
      { label: "Periode", value: `${dayText(invoice.periodStart)} – ${dayText(invoice.periodEnd)}` },
      ...(isFinal
        ? [
            { label: "Factuurdatum", value: dayText(invoice.issueDate) },
            ...(isCredit ? [] : [{ label: "Vervaldatum", value: dayText(invoice.dueDate) }]),
          ]
        : []),
    ],
    lines: lines.map((line) => lineView(line, fromLines.perRate.length > 1)),
    totals: [
      { label: "Subtotaal (excl. btw)", value: formatEuro(subtotalCents) },
      ...(asSent || (isCredit && perRate.length > 0)
        ? perRate.map((group) => ({
            label: `Btw ${vatLabel(group)} over ${formatEuro(group.baseCents)}`,
            value: formatEuro(group.vatCents),
          }))
        : [{ label: "Btw", value: formatEuro(vatCents) }]),
    ],
    total: { label: "Totaal", value: formatEuro(totalCents) },
    totalCents,
    payment: isCredit
      ? []
      : [
          ...(isFinal ? [{ label: "Te voldoen vóór", value: dayText(invoice.dueDate) }] : []),
          ...(seller
            ? [
                { label: "Rekeningnummer (IBAN)", value: seller.iban },
                ...(seller.bic ? [{ label: "BIC", value: seller.bic }] : []),
                { label: "Ten name van", value: seller.accountName },
              ]
            : []),
          { label: "Onder vermelding van", value: number ? `factuurnummer ${number}` : "het factuurnummer" },
        ].filter((fact) => fact.value),
    note: !isCredit
      ? ""
      : totalCents > 0 // It takes back a discount.
        ? "Dit bedrag komt bij wat nog openstaat."
        : "Dit bedrag trekken we af van wat nog openstaat, of betalen we terug.",
  };
}
