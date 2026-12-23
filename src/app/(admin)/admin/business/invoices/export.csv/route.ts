/**
 * GET /admin/business/invoices/export.csv — PR-INVOICE-A7 (lite).
 *
 * Invoice-level CSV for the bookkeeper / accounting platform import. One row per
 * invoice (number, klant, KVK/BTW, period, dates, ex-BTW + BTW + total, status).
 * The unblocked path toward accounting integration: a manual export the operator
 * hands to their accountant, until a live API is chosen.
 *
 * Optional `?status=paid|sent|draft|void|credit` filter. Owner-gated
 * (invoices.read).
 */
import { desc, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { invoices } from "@/lib/db/schema";
import { csvDownload, type CsvValue } from "@/lib/csv";
import { logDownload } from "@/lib/download-log";
import { amsterdamDayKey, dutchInputValue } from "@/lib/dutch-time";
import { requirePermission } from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["draft", "sent", "paid", "void", "credit"] as const;
type InvoiceStatus = (typeof STATUSES)[number];

/** The period, issue and due dates are calendar days, held as midnight UTC. */
const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");
/** "2026-07-10 17:00", Dutch time. */
const moment = (d: Date | null) => (d ? dutchInputValue(d).replace("T", " ") : "");

export async function GET(req: Request) {
  const session = await requirePermission("invoices", "read");

  const url = new URL(req.url);
  const statusParam = url.searchParams.get("status");
  const status = STATUSES.includes(statusParam as InvoiceStatus)
    ? (statusParam as InvoiceStatus)
    : null;

  const rows = await db
    .select()
    .from(invoices)
    .where(status ? eq(invoices.status, status) : undefined)
    .orderBy(desc(invoices.issueDate), desc(invoices.number));

  const header = [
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
  ];

  const lines = rows.map((inv): CsvValue[] => [
    inv.number,
    inv.billToName,
    inv.billToKvk,
    inv.billToBtw,
    day(inv.periodStart),
    day(inv.periodEnd),
    day(inv.issueDate),
    day(inv.dueDate),
    { cents: inv.subtotalCents },
    inv.vatRateBps / 100,
    { cents: inv.vatCents },
    { cents: inv.totalCents },
    inv.status,
    moment(inv.sentAt),
    moment(inv.paidAt),
    inv.externalRef,
  ]);

  const stamp = amsterdamDayKey(new Date());
  await logDownload({
    userId: session.user.id,
    resource: "invoices",
    details: { rows: lines.length, status: status ?? "alle" },
  });
  return csvDownload(`facturen-${status ?? "alle"}-${stamp}.csv`, header, lines);
}
