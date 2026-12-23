/**
 * GET /admin/business/invoices/export.csv — PR-INVOICE-A7 (lite).
 *
 * The invoices for the bookkeeper / accounting platform import: one row per invoice per VAT rate.
 * The rows of an invoice add up to that invoice. The unblocked path toward accounting integration:
 * a manual export the operator hands to their accountant, until a live API is chosen.
 *
 * Without a filter: every invoice that is issued. Drafts and cancelled drafts only with
 * `?status=draft` or `?status=void`, and then without the number and the dates they do not have.
 * Owner-gated (invoices.read).
 */
import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import { invoiceLines, invoices } from "@/lib/db/schema";
import { csvDownload, type CsvValue } from "@/lib/csv";
import { balance } from "@/lib/domain/invoice-balance";
import { logDownload } from "@/lib/download-log";
import { amsterdamDayKey, dutchInputValue } from "@/lib/dutch-time";
import { isDraftNumber } from "@/lib/invoice-labels";
import { invoiceTotals, type InvoiceAmount, type VatGroup } from "@/lib/invoice-totals";
import { requirePermission } from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["draft", "sent", "paid", "void", "credit"] as const;
type InvoiceStatus = (typeof STATUSES)[number];
type Invoice = typeof invoices.$inferSelect;

/** The period, issue and due dates are calendar days, held as midnight UTC. */
const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");
/** "2026-07-10 17:00", Dutch time. */
const moment = (d: Date | null) => (d ? dutchInputValue(d).replace("T", " ") : "");

const HEADER = [
  "number",
  "client_name",
  "kvk",
  "btw",
  "period_start",
  "period_end",
  "issue_date",
  "due_date",
  "subtotal_eur",
  "vat_rate_pct",
  "vat_eur",
  "total_eur",
  "status",
  "sent_at",
  "paid_at",
  "external_ref",
  // The columns before this keep their place: a bookkeeping program reads them by position.
  "factuursoort",
  "crediteert_factuur",
  "ordernummer",
  "btw_reden",
  // Of the whole invoice, so only on its first row. Empty where nothing can be open.
  "open_eur",
];

const NO_VAT_BECAUSE = { reverse_charged: "verlegd", exempt: "vrijgesteld" } as const;

/** The amounts per VAT rate. They add up to what the invoice says, also when that is a cent apart from its lines. */
function perRate(invoice: Invoice, lines: InvoiceAmount[]): VatGroup[] {
  const { subtotalCents, vatCents, vatRateBps } = invoice;
  const [first, ...rest] = invoiceTotals(lines).perRate;
  if (!first) return [{ vatRateBps, vatNote: null, baseCents: subtotalCents, vatCents }];
  const left = (total: number, amount: (group: VatGroup) => number) => rest.reduce((sum, group) => sum - amount(group), total);
  return [{ ...first, baseCents: left(subtotalCents, (g) => g.baseCents), vatCents: left(vatCents, (g) => g.vatCents) }, ...rest];
}

export async function GET(req: Request) {
  const session = await requirePermission("invoices", "read");

  const asked = new URL(req.url).searchParams.get("status");
  const status = STATUSES.includes(asked as InvoiceStatus) ? (asked as InvoiceStatus) : null;

  const original = alias(invoices, "original");
  const found = await db
    .select({ invoice: invoices, credits: original.number, openCents: balance.openCents })
    .from(invoices)
    .leftJoin(original, eq(original.id, invoices.creditsInvoiceId))
    .where(
      status
        ? eq(invoices.status, status)
        : // An invoice whose mail did not leave is issued all the same.
          or(inArray(invoices.status, ["sent", "paid", "credit"]), and(eq(invoices.status, "draft"), isNotNull(invoices.issuedAt))),
    )
    .orderBy(desc(invoices.issueDate), desc(invoices.number));
  const ids = found.map((row) => row.invoice.id);
  const lines = ids.length === 0 ? [] : await db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, ids));
  const linesOf = new Map<string, InvoiceAmount[]>(ids.map((id) => [id, []]));
  for (const line of lines) linesOf.get(line.invoiceId)!.push(line);

  const rows = found.flatMap(({ invoice, credits, openCents }) => {
    const issued = Boolean(invoice.issuedAt) || ["sent", "paid", "credit"].includes(invoice.status);
    const isCredit = invoice.status === "credit" || Boolean(invoice.creditsInvoiceId);
    const hasOpen = issued && !isCredit && invoice.status !== "void";
    return perRate(invoice, linesOf.get(invoice.id)!).map((group, i): CsvValue[] => [
      isDraftNumber(invoice.number) ? "" : invoice.number,
      invoice.billToName,
      invoice.billToKvk,
      invoice.billToBtw,
      day(invoice.periodStart),
      day(invoice.periodEnd),
      issued ? day(invoice.issueDate) : "",
      issued ? day(invoice.dueDate) : "",
      { cents: group.baseCents },
      group.vatRateBps / 100,
      { cents: group.vatCents },
      { cents: group.baseCents + group.vatCents },
      invoice.status === "draft" && issued ? "issued" : invoice.status,
      moment(invoice.sentAt),
      moment(invoice.paidAt),
      invoice.externalRef,
      isCredit ? "creditfactuur" : "factuur",
      credits,
      invoice.clientReference,
      group.vatNote ? NO_VAT_BECAUSE[group.vatNote] : "",
      hasOpen && i === 0 ? { cents: openCents } : "",
    ]);
  });

  await logDownload({
    userId: session.user.id,
    resource: "invoices",
    details: { rows: rows.length, status: status ?? "issued" },
  });
  return csvDownload(`facturen-${status ?? "definitief"}-${amsterdamDayKey(new Date())}.csv`, HEADER, rows);
}
