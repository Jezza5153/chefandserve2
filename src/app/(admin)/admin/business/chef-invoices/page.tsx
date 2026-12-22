/**
 * /admin/business/chef-invoices — CHEF-PR7. The office queue for ZZP chef
 * self-bills: submitted → approve/reject, approved → mark paid. Looking is
 * cockpit.read; see ./actions for who decides. Decisions are atomic (guarded on
 * status), audited, and notify the chef. Distinct from klant-billing
 * (/admin/business/invoices, invoicing-chat lane).
 */
import { listPendingChefInvoices } from "@/lib/domain/chef-invoices";
import { formatEuro } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { getDownloadUrl, r2IsConfigured } from "@/lib/r2";

import { decideAction } from "./actions";

export const metadata = { title: "ZZP-facturen" };
export const dynamic = "force-dynamic";

function Btn({ id, decision, label, tone }: { id: string; decision: string; label: string; tone: "go" | "no" }) {
  return (
    <form action={decideAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value={decision} />
      <button
        className={`rounded-full px-3 py-1 text-xs font-medium ${
          tone === "go"
            ? "bg-emerald-600 text-white hover:bg-emerald-700"
            : "border border-burgundy/30 text-burgundy hover:bg-burgundy/10"
        }`}
      >
        {label}
      </button>
    </form>
  );
}

/** Reject with an optional reason (the chef sees it on /chef/facturen). */
function RejectBtn({ id }: { id: string }) {
  return (
    <form action={decideAction} className="flex items-center gap-1.5">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value="rejected" />
      <input
        name="decisionNote"
        placeholder="reden (optioneel)"
        className="w-32 rounded-md border border-ink-200 px-2 py-1 text-xs focus:border-burgundy focus:outline-none"
      />
      <button className="rounded-full border border-burgundy/30 px-3 py-1 text-xs font-medium text-burgundy hover:bg-burgundy/10">
        Afwijzen
      </button>
    </form>
  );
}

export default async function AdminChefInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await requirePermission("cockpit", "read");
  const mayDecide = await hasPermission(session, "payroll", "write");
  const mayPay = await hasPermission(session, "payroll", "pay");
  const { error } = await searchParams;
  const rows = await listPendingChefInvoices();

  const pdf = new Map<string, string>();
  if (r2IsConfigured()) {
    await Promise.all(
      rows.filter((r) => r.invoiceR2Key).map(async (r) => {
        try {
          pdf.set(r.id, await getDownloadUrl(r.invoiceR2Key!));
        } catch {
          /* skip a broken key */
        }
      }),
    );
  }

  return (
    <div className="mx-auto max-w-4xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">ZZP-facturen</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Facturen van ZZP-chefs</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">
        Zelf-facturen van ZZP-chefs voor gewerkte uren. Goedkeuren → daarna markeren als
        betaald. Dit staat los van de klant-facturatie.
      </p>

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
                  {r.periodFrom ? `${r.periodFrom}${r.periodTo ? ` – ${r.periodTo}` : ""}` : "geen periode"}
                  {r.reference ? ` · ${r.reference}` : ""}
                  {pdf.has(r.id) ? (
                    <>
                      {" · "}
                      <a href={pdf.get(r.id)} target="_blank" rel="noopener noreferrer" className="text-burgundy hover:underline">
                        📎 PDF
                      </a>
                    </>
                  ) : r.invoiceR2Key ? " · PDF bijgevoegd" : ""}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {r.status === "submitted" ? (
                  mayDecide ? (
                    <>
                      <Btn id={r.id} decision="approved" label="Goedkeuren" tone="go" />
                      <RejectBtn id={r.id} />
                    </>
                  ) : null
                ) : r.paymentBatch ? (
                  <span className="text-xs text-ink-500">Wordt betaald met {r.paymentBatch}</span>
                ) : mayPay ? (
                  <Btn id={r.id} decision="paid" label="Markeer betaald" tone="go" />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
