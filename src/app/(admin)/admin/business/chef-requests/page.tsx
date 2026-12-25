/**
 * /admin/business/chef-requests — CHEF-PR9b. The office's queue of chef vacation +
 * expense requests. Time off is for whoever plans: chefs.write. Requests about money are
 * shown to cockpit.read, and deciding on those needs payroll.write.
 * Decisions are atomic (guarded on status='pending'), audited under the actor, and
 * notify the chef. Reached from the "chef_request" notification's deep link.
 */
import { revalidatePath } from "next/cache";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Icon } from "@/components/admin/icons";
import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { fieldClass } from "@/components/forms/Fields";
import {
  changePassedOnAmount,
  decideExpenseClaim,
  decideVacationRequest,
  listPassableClaims,
  listPendingChefRequests,
  type ClaimRefusal,
  type PassableClaim,
  type PassOnRefusal,
} from "@/lib/domain/chef-requests";
import { CATEGORIE_LABEL } from "@/lib/domain/expense-claims";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { formatDutchDay, formatDutchRange } from "@/lib/dutch-time";
import { euroError, parseEuroCents } from "@/lib/euro";
import { formatEuro } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { r2IsConfigured } from "@/lib/r2";

import { PassOnAmount } from "./PassOnAmount";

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

/** The same for a claim, by the reason of `decideExpenseClaim`. */
const CLAIM_NOT_SAVED: Record<ClaimRefusal, string> = {
  "not-pending": "Over deze declaratie is al beslist. Er is niets veranderd. Ververs de pagina.",
  "not-own-shift": "Niet opgeslagen: deze chef stond niet op die dienst. Kies een andere dienst.",
  "sell-without-shift": "Niet opgeslagen: kies eerst de dienst. De klant van die dienst betaalt de kosten.",
  "bad-sell-amount": "Niet opgeslagen: vul in wat de klant betaalt, of haal het vinkje bij doorbelasten weg.",
};

/** The same for the amount a client pays, by the reason of `changePassedOnAmount`. */
const AMOUNT_NOT_SAVED: Record<PassOnRefusal, string> = {
  "not-approved": "Niet opgeslagen: deze declaratie is niet goedgekeurd.",
  "no-client": "Niet opgeslagen: deze declaratie hoort bij geen klant, dus niemand kan hem betalen.",
  "bad-sell-amount": "Niet opgeslagen: vul een bedrag boven nul in. Betaalt de klant niets, laat het veld dan leeg.",
  "on-invoice": "Niet opgeslagen: deze kosten staan al op een factuur die vaststaat. Klopt die niet, maak dan een creditfactuur.",
  changed: "Niet opgeslagen: deze declaratie is intussen veranderd. Ververs de pagina.",
};

const SAVED: Record<string, string> = {
  "amount-changed": "Bedrag voor de klant opgeslagen. Voor de chef verandert er niets.",
  approved:
    "Declaratie goedgekeurd. De chef heeft bericht gekregen. Uitbetalen doe je bij Payroll. Een zzp-chef zet het bedrag op zijn eigen factuur.",
  rejected: "Declaratie afgewezen. De chef heeft bericht gekregen.",
};

async function decideVacation(formData: FormData) {
  "use server";
  const session = await requirePermission("chefs", "write");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!id || (decision !== "approved" && decision !== "rejected")) return;
  const mayDecidePayout = await hasPermission(session, "payroll", "write");
  const decisionNote = String(formData.get("reason") ?? "");
  const res = await decideVacationRequest({ id, decidedBy: session.user.id, decision, decisionNote, mayDecidePayout });
  revalidatePath("/admin/business/chef-requests");
  if (!res.ok) redirect(`/admin/business/chef-requests?error=${res.reason}`);
}

async function decideExpense(_previous: string | null, formData: FormData): Promise<string | null> {
  "use server";
  const session = await requirePermission("payroll", "write");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!id || (decision !== "approved" && decision !== "rejected")) return CLAIM_NOT_SAVED["not-pending"];

  const passOn = formData.has("passOn");
  const sell = passOn ? parseEuroCents(formData.get("sellAmountEur")) : null;
  if (sell?.error) return `Bedrag voor de klant: ${euroError(sell.error)}`;
  const res = await decideExpenseClaim({
    id,
    decidedBy: session.user.id,
    decision,
    decisionNote: String(formData.get("reason") ?? ""),
    shiftId: String(formData.get("shiftId") ?? "") || null,
    // Ticked and left empty is no amount, and not "the client pays nothing".
    sellAmountCents: passOn ? (sell?.cents ?? 0) : null,
  });
  if (!res.ok) return CLAIM_NOT_SAVED[res.reason];
  revalidatePath("/admin/business/chef-requests");
  redirect(`/admin/business/chef-requests?ok=${decision}`);
}

async function changeAmount(_previous: string | null, formData: FormData): Promise<string | null> {
  "use server";
  const session = await requirePermission("payroll", "write");
  await assertImpersonationAllowed(); // it can change an invoice of the client
  const sell = parseEuroCents(formData.get("sellAmountEur"));
  if (sell.error) return `Bedrag voor de klant: ${euroError(sell.error)}`;
  const res = await changePassedOnAmount({
    claimId: String(formData.get("id") ?? ""),
    sellAmountCents: sell.cents,
    actorUserId: session.user.id,
  });
  if (!res.ok) return AMOUNT_NOT_SAVED[res.reason];
  revalidatePath("/admin/business/chef-requests");
  redirect("/admin/business/chef-requests?ok=amount-changed");
}

const APPROVE = "rounded-full bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-700";
const REJECT = "rounded-full border border-burgundy/30 px-3 py-1 text-xs font-medium text-burgundy hover:bg-burgundy/10";

/** Refusing takes a second step, with room for the reason. */
function RejectFields({ id }: { id: string }) {
  return (
    <>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value="rejected" />
      <label className="block">
        <span className="mb-1 block text-xs text-ink-700">Reden (de chef leest dit)</span>
        <textarea name="reason" rows={2} maxLength={1000} className={fieldClass} />
      </label>
      <button className={REJECT}>Afwijzen</button>
    </>
  );
}

const rejectSummary = <summary className="cursor-pointer text-xs text-burgundy">Afwijzen, met een reden</summary>;

function DecideButtons({ id, action }: { id: string; action: (formData: FormData) => Promise<void> }) {
  return (
    <div className="shrink-0 space-y-2">
      <form action={action}>
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="decision" value="approved" />
        <button className={APPROVE}>Goedkeuren</button>
      </form>
      <details>
        {rejectSummary}
        <form action={action} className="mt-2 w-64 max-w-full space-y-2">
          <RejectFields id={id} />
        </form>
      </details>
    </div>
  );
}

type Claim = Awaited<ReturnType<typeof listPendingChefRequests>>["expenses"][number];

/** With an approval comes the shift, and whether the client pays the cost. That is off until somebody ticks it. */
function DecideClaim({ claim, action }: { claim: Claim; action: AnswerAction }) {
  return (
    <div className="mt-3 space-y-3">
      <AnswerForm action={action} className="grid gap-3 sm:grid-cols-2">
        <input type="hidden" name="id" value={claim.id} />
        <input type="hidden" name="decision" value="approved" />
        <label className="block">
          <span className="mb-1 block text-xs text-ink-700">Hoort bij dienst (laatste 60 dagen)</span>
          <select
            name="shiftId"
            defaultValue={claim.shifts.some((s) => s.shiftId === claim.shiftId) ? claim.shiftId! : ""}
            className={fieldClass}
          >
            <option value="">Geen dienst gekozen</option>
            {claim.shifts.map((s) => (
              <option key={s.shiftId} value={s.shiftId}>
                {formatDutchDay(s.startsAt)} · {s.clientName}
              </option>
            ))}
          </select>
        </label>
        <div>
          <input id={`pass-on-${claim.id}`} type="checkbox" name="passOn" className="peer mr-2" />
          <label htmlFor={`pass-on-${claim.id}`} className="text-xs text-ink-700">
            Doorbelasten aan de klant van die dienst
          </label>
          <label className="mt-2 hidden peer-checked:block">
            <span className="mb-1 block text-xs text-ink-700">Bedrag voor de klant in euro, excl. btw</span>
            <PassOnAmount costCents={claim.amountCents} cents={claim.amountCents} />
          </label>
        </div>
        <div className="col-span-full">
          <button className={APPROVE}>Goedkeuren</button>
        </div>
      </AnswerForm>
      <details>
        {rejectSummary}
        <AnswerForm action={action} className="mt-2 max-w-md space-y-2">
          <RejectFields id={claim.id} />
        </AnswerForm>
      </details>
    </div>
  );
}

/** Approved costs that are on no issued invoice: what the client pays can still change. */
function PassedOnCosts({ claims, action }: { claims: PassableClaim[]; action: AnswerAction | null }) {
  return (
    <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
      <h2 className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">Goedgekeurde kosten: wat de klant betaalt</h2>
      <p className="mt-1 text-xs text-ink-500">
        Dit kan veranderen tot de factuur met deze kosten vaststaat. Laat het veld leeg als wij de kosten zelf dragen.
      </p>
      <ul className="mt-3 divide-y divide-ink-100">
        {claims.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-ink-900">
                {c.chefName} · {CATEGORIE_LABEL[c.category] ?? c.category} · {formatEuro(c.amountCents)}
              </p>
              <p className="text-xs text-ink-500">
                {c.clientName} betaalt {c.sellAmountCents === null ? "niets" : `${formatEuro(c.sellAmountCents)} excl. btw`}
                {c.description ? ` · ${c.description}` : ""}
                {c.draftInvoiceId ? (
                  <>
                    {" · "}
                    <Link href={`/admin/business/invoices/${c.draftInvoiceId}`} className="text-burgundy underline">
                      staat op een conceptfactuur
                    </Link>
                  </>
                ) : null}
              </p>
            </div>
            {action ? (
              <AnswerForm key={c.sellAmountCents} action={action} className="w-64 max-w-full space-y-2">
                <input type="hidden" name="id" value={c.id} />
                <label className="block">
                  <span className="mb-1 block text-xs text-ink-700">Bedrag voor de klant in euro, excl. btw</span>
                  <PassOnAmount costCents={c.amountCents} cents={c.sellAmountCents} />
                </label>
                <button className={APPROVE}>Opslaan</button>
              </AnswerForm>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function AdminChefRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const session = await requirePermission("chefs", "write");
  const seesMoney = await hasPermission(session, "cockpit", "read");
  const mayDecideMoney = await hasPermission(session, "payroll", "write");
  const pending = await listPendingChefRequests();
  const vacation = pending.vacation.filter((r) => seesMoney || r.kind === "time_off");
  const expenses = seesMoney ? pending.expenses : [];
  const passable = seesMoney ? await listPassableClaims() : [];
  const total = vacation.length + expenses.length;

  const sp = await searchParams;
  const notSaved = NOT_SAVED[sp.error ?? ""];
  const saved = SAVED[sp.ok ?? ""];
  const canOpen = r2IsConfigured();

  return (
    <div className="mx-auto max-w-4xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Chef-verzoeken</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Vakantie &amp; declaraties</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">
        Openstaande verzoeken van chefs. Goedkeuren of afwijzen wordt vastgelegd en de chef
        krijgt een melding. Bij goedgekeurde vrije dagen staat de chef die dagen op niet
        beschikbaar. Een goedgekeurde declaratie betaal je uit bij Payroll.
      </p>
      {saved ? (
        <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {saved}
        </p>
      ) : null}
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
                  <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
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
                    {r.kind === "time_off" || mayDecideMoney ? <DecideButtons id={r.id} action={decideVacation} /> : null}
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
                  <li key={c.id} className="py-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-ink-900">{c.chefName}</p>
                      <p className="text-xs text-ink-500">
                        {CATEGORIE_LABEL[c.category] ?? c.category} · {formatEuro(c.amountCents)}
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
                    {mayDecideMoney ? <DecideClaim claim={c} action={decideExpense} /> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}

      {passable.length > 0 ? <PassedOnCosts claims={passable} action={mayDecideMoney ? changeAmount : null} /> : null}

      <p className="mt-6 flex items-center gap-1.5 text-xs text-ink-400">
        <Icon name="info" className="h-3.5 w-3.5" />
        Beslissingen zijn definitief in de wachtrij — de chef ziet de uitkomst direct.
      </p>
    </div>
  );
}
