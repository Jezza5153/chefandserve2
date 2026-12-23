/**
 * /admin/business/chef-requests — CHEF-PR9b. The owner's queue of chef vacation +
 * expense requests, with one-tap approve/reject. Looking needs cockpit.read, deciding on
 * time off chefs.write, on an expense or a payout of holiday money also payroll.write.
 * Decisions are atomic (guarded on status='pending'), audited under the actor, and
 * notify the chef. Reached from the "chef_request" notification's deep link.
 */
import { revalidatePath } from "next/cache";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Icon } from "@/components/admin/icons";
import {
  decideExpenseClaim,
  decideVacationRequest,
  listPendingChefRequests,
} from "@/lib/domain/chef-requests";
import { formatDutchDay, formatDutchRange } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { r2IsConfigured } from "@/lib/r2";

export const metadata = { title: "Chef-verzoeken" };
export const dynamic = "force-dynamic";

/** Why a decision was not saved, by the reason of `decideVacationRequest`. */
const NOT_SAVED: Record<string, string> = {
  "not-pending": "Dit verzoek was al beslist, of jij mag hier niet over beslissen. Er is niets veranderd.",
  "bad-dates":
    "Niet goedgekeurd: de laatste vrije dag ligt voor de eerste. Wijs het verzoek af en vraag de chef om een nieuw verzoek.",
  "too-many-days":
    "Niet goedgekeurd: de periode is langer dan een jaar. Wijs het verzoek af en vraag de chef om een nieuw verzoek.",
};

const day = (key: string) => formatDutchDay(key, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

const CATEGORY_LABEL: Record<string, string> = {
  reiskosten: "Reiskosten",
  parkeren: "Parkeren",
  ov: "OV",
  kilometers: "Kilometers",
  overig: "Overig",
};

async function decideVacation(formData: FormData) {
  "use server";
  const session = await requirePermission("chefs", "write");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!id || (decision !== "approved" && decision !== "rejected")) return;
  const mayDecidePayout = await hasPermission(session, "payroll", "write");
  const res = await decideVacationRequest({ id, decidedBy: session.user.id, decision, mayDecidePayout });
  revalidatePath("/admin/business/chef-requests");
  if (!res.ok) redirect(`/admin/business/chef-requests?error=${res.reason}`);
}

async function decideExpense(formData: FormData) {
  "use server";
  const session = await requirePermission("payroll", "write");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!id || (decision !== "approved" && decision !== "rejected")) return;
  await decideExpenseClaim({ id, decidedBy: session.user.id, decision });
  revalidatePath("/admin/business/chef-requests");
}

function DecideButtons({
  id,
  action,
}: {
  id: string;
  action: (formData: FormData) => Promise<void>;
}) {
  return (
    <div className="flex shrink-0 gap-2">
      <form action={action}>
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="decision" value="approved" />
        <button className="rounded-full bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-700">
          Goedkeuren
        </button>
      </form>
      <form action={action}>
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="decision" value="rejected" />
        <button className="rounded-full border border-burgundy/30 px-3 py-1 text-xs font-medium text-burgundy hover:bg-burgundy/10">
          Afwijzen
        </button>
      </form>
    </div>
  );
}

export default async function AdminChefRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await requirePermission("cockpit", "read");
  const mayDecideTimeOff = await hasPermission(session, "chefs", "write");
  const mayDecideMoney = await hasPermission(session, "payroll", "write");
  const { vacation, expenses } = await listPendingChefRequests();
  const total = vacation.length + expenses.length;

  const notSaved = NOT_SAVED[(await searchParams).error ?? ""];
  const canOpen = r2IsConfigured();

  return (
    <div className="mx-auto max-w-4xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Chef-verzoeken</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Vakantie &amp; declaraties</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">
        Openstaande verzoeken van chefs. Goedkeuren of afwijzen wordt vastgelegd en de chef
        krijgt een melding. Bij goedgekeurde vrije dagen staat de chef die dagen op niet
        beschikbaar. Payroll verwerkt de uiteindelijke uitbetaling.
      </p>
      {notSaved ? (
        <p role="alert" className="mt-4 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {notSaved}
        </p>
      ) : null}

      {total === 0 ? (
        <p className="mt-6 rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-500">
          Geen openstaande chef-verzoeken.
        </p>
      ) : (
        <div className="mt-6 space-y-6">
          {vacation.length > 0 ? (
            <section className="rounded-lg border border-ink-200 bg-white p-5">
              <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
                Vakantie ({vacation.length})
              </p>
              <ul className="mt-3 divide-y divide-ink-100">
                {vacation.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-ink-900">{r.chefName}</p>
                      <p className="text-xs text-ink-500">
                        {r.kind === "payout"
                          ? `Uitbetaling ${r.amountCents != null ? formatEuro(r.amountCents) : "—"}`
                          : `Vrij: ${r.startDate ? day(r.startDate) : "geen datum ingevuld"}${r.endDate && r.endDate !== r.startDate ? ` t/m ${day(r.endDate)}` : ""}`}
                        {r.note ? ` · ${r.note}` : ""}
                      </p>
                      {r.booked.length > 0 ? (
                        <div className="mt-1 text-xs text-burgundy">
                          <p>Staat in die periode al ingepland. Goedkeuren haalt de chef daar niet af:</p>
                          <ul className="list-disc pl-4">
                            {r.booked.map((b) => (
                              <li key={b.shiftId}>
                                <Link href={`/admin/business/shifts/${b.shiftId}`} className="underline">
                                  {b.client}, {formatDutchRange(b.startsAt, b.endsAt)}
                                </Link>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                    {(r.kind === "payout" ? mayDecideMoney : mayDecideTimeOff) ? <DecideButtons id={r.id} action={decideVacation} /> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {expenses.length > 0 ? (
            <section className="rounded-lg border border-ink-200 bg-white p-5">
              <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
                Declaraties ({expenses.length})
              </p>
              <ul className="mt-3 divide-y divide-ink-100">
                {expenses.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-ink-900">{c.chefName}</p>
                      <p className="text-xs text-ink-500">
                        {CATEGORY_LABEL[c.category] ?? c.category} · {formatEuro(c.amountCents)}
                        {c.description ? ` · ${c.description}` : ""}
                        {c.receiptR2Key && canOpen ? (
                          <>
                            {" · "}
                            <a
                              href={`/api/office-file/receipt/${c.id}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-burgundy hover:underline"
                            >
                              📎 Bon bekijken
                            </a>
                          </>
                        ) : c.receiptR2Key ? (
                          " · bon bijgevoegd"
                        ) : null}
                      </p>
                    </div>
                    {mayDecideMoney ? <DecideButtons id={c.id} action={decideExpense} /> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}

      <p className="mt-6 flex items-center gap-1.5 text-xs text-ink-400">
        <Icon name="info" className="h-3.5 w-3.5" />
        Beslissingen zijn definitief in de wachtrij — de chef ziet de uitkomst direct.
      </p>
    </div>
  );
}
