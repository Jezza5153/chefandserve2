/**
 * /admin/business/chef-invoices — CHEF-PR7. The office queue for ZZP chef
 * self-bills: submitted → approve/reject on ./[id], approved → mark paid. Looking is
 * cockpit.read; see ./actions for who decides. Decisions are atomic (guarded on
 * status), audited, and notify the chef. Distinct from klant-billing
 * (/admin/business/invoices, invoicing-chat lane).
 */
import Link from "next/link";

import { SubmitButton } from "@/components/forms/SubmitButton";
import { listPendingChefInvoices } from "@/lib/domain/chef-invoices";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { r2IsConfigured } from "@/lib/r2";

import { decideAction } from "./actions";

export const metadata = { title: "ZZP-facturen" };
export const dynamic = "force-dynamic";

const SAVED: Record<string, string> = {
  approved: "Factuur goedgekeurd. Betalen doe je bij Betalingen, of hieronder als het geld al weg is.",
  rejected: "Factuur afgewezen. De chef heeft bericht gekregen en kan een nieuwe sturen.",
  paid: "Factuur gemarkeerd als betaald. De chef heeft bericht gekregen.",
};

const day = (key: string) => formatDutchDay(key, { day: "numeric", month: "short", year: "numeric" });

export default async function AdminChefInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const session = await requirePermission("cockpit", "read");
  const mayDecide = await hasPermission(session, "payroll", "write");
  const mayPay = await hasPermission(session, "payroll", "pay");
  const { error, ok } = await searchParams;
  const saved = ok && Object.hasOwn(SAVED, ok) ? SAVED[ok] : null;
  const rows = await listPendingChefInvoices();

  const canOpen = r2IsConfigured();

  return (
    <div className="mx-auto max-w-4xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">ZZP-facturen</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Facturen van ZZP-chefs</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">
        Zelf-facturen van ZZP-chefs voor gewerkte uren. Leg een factuur eerst naast het goedgekeurde
        werk, keur hem goed en betaal hem daarna. Dit staat los van de klant-facturatie.
      </p>

      {saved ? (
        <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {saved}
        </p>
      ) : null}

      {error ? (
        <p className="mt-4 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {error === "in-payment-batch"
            ? "Deze factuur zit in een betaalbatch en wordt betaald zodra die batch betaald is. Betaal je hem toch zelf? Annuleer dan eerst de batch bij Betalingen."
            : "Deze factuur is in de tussentijd al veranderd."}
        </p>
      ) : null}

      {rows.length === 0 ? (
        <p className="mt-6 rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-500">
          Geen openstaande ZZP-facturen.
        </p>
      ) : (
        <ul className="mt-6 divide-y divide-ink-100 rounded-lg border border-ink-200 bg-white">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-ink-900">
                  {r.chefName} · {formatEuro(r.amountCents)}
                  <span className="ml-2 font-ui text-[10px] uppercase tracking-[0.15em] text-ink-500">
                    {r.status === "approved" ? "goedgekeurd" : "ingediend"}
                  </span>
                </p>
                <p className="text-xs text-ink-500">
                  {r.periodFrom || r.periodTo
                    ? [r.periodFrom, r.periodTo].map((key) => (key ? day(key) : "…")).join(" – ")
                    : "geen periode"}
                  {r.reference ? ` · ${r.reference}` : ""}
                  {r.invoiceR2Key && canOpen ? (
                    <>
                      {" · "}
                      <a href={`/api/office-file/chef-invoice/${r.id}`} target="_blank" rel="noopener noreferrer" className="text-burgundy hover:underline">
                        📎 PDF
                      </a>
                    </>
                  ) : r.invoiceR2Key ? " · PDF bijgevoegd" : ""}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Link
                  href={`/admin/business/chef-invoices/${r.id}`}
                  className="rounded-full border border-ink-200 px-3 py-1 text-xs font-medium text-ink-700 hover:bg-bg-gray"
                >
                  {r.status === "submitted" && mayDecide ? "Controleren en beslissen" : "Bekijken"}
                </Link>
                {r.paymentBatch ? (
                  <span className="text-xs text-ink-500">Wordt betaald met {r.paymentBatch}</span>
                ) : r.status === "approved" && mayPay ? (
                  <form action={decideAction}>
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="decision" value="paid" />
                    <SubmitButton className="rounded-full bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-700">
                      Markeer betaald
                    </SubmitButton>
                  </form>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
