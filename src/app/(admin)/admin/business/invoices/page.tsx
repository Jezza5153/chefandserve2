/**
 * /admin/business/invoices — facturatie (PR-INVOICE-A5).
 *
 * Owner surface (looking: invoices.read, acting: invoices.write) to:
 *   - Generate an invoice for a klant + period from approved hours, costs and corrections.
 *   - See every invoice with its status + "wat gebeurt er nu?".
 * Sending, payments, crediting and cancelling live on the per-invoice detail page.
 */
import { desc, eq } from "drizzle-orm";
import Link from "next/link";
import type { ReactNode } from "react";

import { db } from "@/lib/db/client";
import { clients, invoices } from "@/lib/db/schema";
import { getDebiteurenOuderdom, ouderdomSamenvatting, type OpenstaandeFactuur } from "@/lib/domain/invoice-aging";
import { balance } from "@/lib/domain/invoice-balance";
import { amsterdamDayKey, formatDutchDay, getDutchMonthRange, shiftMonthKey } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { invoiceStatusView, invoiceToneClasses, isDraftNumber, shownInvoiceNumber } from "@/lib/invoice-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { shownAnswer } from "@/lib/portal-answers";

import { getUnbilledByClient, type UnbilledClient } from "@/lib/domain/invoicing";

import { AnswerNote } from "../AnswerNote";
import { generateInvoiceAction } from "./actions";
import { INVOICE_ANSWERS } from "./answers";

export const metadata = { title: "Facturen", robots: { index: false } };
export const dynamic = "force-dynamic";

function fmtDate(d: Date | string): string {
  return formatDutchDay(d, { day: "numeric", month: "short", year: "numeric" });
}

/** "2 diensten · 1 kostenpost · 1 correctie · 3 okt 2026 – 7 okt 2026" */
function whatWaits(u: UnbilledClient): string {
  const days = [...new Set([u.oldestShiftDate, u.newestShiftDate])].map(fmtDate).join(" – ");
  const count = (n: number, one: string, more: string) => (n > 0 ? `${n} ${n === 1 ? one : more}` : "");
  return [
    count(u.hoursCount, "dienst", "diensten"),
    count(u.costsCount, "kostenpost", "kostenposten"),
    count(u.correctionsCount, "correctie", "correcties"),
    // A receipt says little about a day.
    u.hoursCount + u.correctionsCount > 0 ? days : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; err?: string; status?: string }>;
}) {
  const session = await requirePermission("invoices", "read");
  const mayWrite = await hasPermission(session, "invoices", "write");
  const sp = await searchParams;
  const STATUSES = ["draft", "sent", "paid", "void", "credit"] as const;
  const statusFilter = STATUSES.includes(sp.status as (typeof STATUSES)[number])
    ? (sp.status as (typeof STATUSES)[number])
    : null;

  // Period default: last calendar month (same convention as payroll).
  const lastMonth = getDutchMonthRange(shiftMonthKey(amsterdamDayKey(new Date()).slice(0, 7), -1));

  const clientRows = await db
    .select({ id: clients.id, companyName: clients.companyName })
    .from(clients)
    .orderBy(clients.companyName, clients.id);

  const rows = await db
    .select({ inv: invoices, balance })
    .from(invoices)
    .where(statusFilter ? eq(invoices.status, statusFilter) : undefined)
    .orderBy(desc(invoices.issueDate), desc(invoices.createdAt), invoices.id)
    .limit(100);

  // Proactive worklist: what is on no live invoice yet, per klant.
  const unbilled = await getUnbilledByClient();
  const unbilledTotal = unbilled.reduce((sum, u) => sum + u.totalCents, 0);

  // Over ALLE openstaande facturen, niet over de 100 rijen hierboven: met een statusfilter
  // op "paid" las het openstaande bedrag anders € 0 terwijl het geld gewoon uitstond.
  const ouderdom = await getDebiteurenOuderdom(new Date());
  const openCents = ouderdom.openCents;

  return (
    <div className="mx-auto max-w-5xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Operations
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">Facturen</h1>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700">
        Maak een factuur uit goedgekeurde uren, verstuur die naar de klant en volg
        de betaling. Staat er voor die periode nog een concept open, dan komt wat nieuw is
        daarbij. Is de factuur al weg, dan komt het op een nieuwe.
      </p>

      <AnswerNote answer={shownAnswer(INVOICE_ANSWERS, sp)} />

      {/* Generate */}
      {mayWrite ? (
        <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
          <h2 className="font-serif text-xl text-ink-900">Nieuwe factuur</h2>
          <p className="mt-1 text-sm text-ink-500">
            Alle goedgekeurde uren in de periode die nog niet op een factuur staan, ook als ze
            al naar payroll zijn. Kosten die je doorbelast en correcties op eerdere uren gaan altijd mee.
          </p>
          <form action={generateInvoiceAction} className="mt-4 flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                Klant
              </span>
              <select
                name="clientId"
                required
                defaultValue=""
                className="min-w-[14rem] rounded border border-ink-200 bg-white px-3 py-2 text-sm text-ink-900 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
              >
                <option value="" disabled>
                  Kies een klant…
                </option>
                {clientRows.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.companyName}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                Periode van
              </span>
              <input
                type="date"
                name="periodStart"
                required
                defaultValue={lastMonth.startKey}
                className="rounded border border-ink-200 bg-white px-3 py-2 font-mono text-sm text-ink-900 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
              />
            </label>
            <label className="block">
              <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                Periode tot
              </span>
              <input
                type="date"
                name="periodEnd"
                required
                defaultValue={lastMonth.endKey}
                className="rounded border border-ink-200 bg-white px-3 py-2 font-mono text-sm text-ink-900 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
              />
            </label>
            <button
              type="submit"
              className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
            >
              Maak factuur
            </button>
          </form>
        </section>
      ) : null}

      {/* Te factureren — proactive worklist */}
      {unbilled.length > 0 ? (
        <section className="mt-10">
          <div className="flex items-baseline justify-between">
            <h2 className="font-serif text-xl text-ink-900">Te factureren</h2>
            <p className="text-sm text-ink-500">
              {formatEuro(unbilledTotal)} excl. btw wacht op een factuur
            </p>
          </div>
          <ul className="mt-3 space-y-2">
            {unbilled.map((u) => (
              <li
                key={u.clientId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/40 p-4"
              >
                <div className="min-w-0">
                  <p className="font-serif text-base text-ink-900">{u.companyName}</p>
                  <p className="mt-0.5 text-xs text-ink-500">
                    {whatWaits(u)}
                  </p>
                  {u.totalCents <= 0 ? (
                    <p className="mt-0.5 text-xs text-amber-800">
                      {u.totalCents < 0
                        ? "Dit komt onder nul uit. Het gaat mee met een volgende factuur, of maak een creditfactuur."
                        : "Dit telt op tot nul euro, dus er komt geen factuur. Het gaat mee zodra er iets te factureren is."}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-sm text-ink-900">{formatEuro(u.totalCents)}</span>
                  {mayWrite && u.totalCents > 0 ? (
                    <form action={generateInvoiceAction}>
                      <input type="hidden" name="clientId" value={u.clientId} />
                      <input type="hidden" name="periodStart" value={u.oldestShiftDate} />
                      <input type="hidden" name="periodEnd" value={u.newestShiftDate} />
                      <button
                        type="submit"
                        className="rounded-full bg-burgundy px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
                      >
                        Maak factuur
                      </button>
                    </form>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Debiteurenouderdom — een lijst op uitgiftedatum vertelt niet wie je eerst moet
          bellen. Alleen tonen als er iets openstaat; de bakken zijn de belronde. */}
      {ouderdom.openAantal > 0 ? (
        <section className="mt-10">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-serif text-xl text-ink-900">Openstaand &amp; ouderdom</h2>
            <p className="text-sm text-ink-500">{ouderdomSamenvatting(ouderdom)}</p>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {ouderdom.bakken.map((b) => (
              <div
                key={b.bak}
                className={`rounded-lg border p-3 ${
                  b.aantal === 0
                    ? "border-ink-200 bg-white text-ink-400"
                    : b.bak === "90+"
                      ? "border-red-300 bg-red-50/60"
                      : b.bak === "61-90"
                        ? "border-amber-300 bg-amber-50/60"
                        : "border-ink-200 bg-white"
                }`}
              >
                <p className="font-ui text-[10px] uppercase tracking-[0.15em] text-ink-500">{b.label}</p>
                <p className="mt-1 font-serif text-lg text-ink-900">{formatEuro(b.cents)}</p>
                <p className="text-xs text-ink-500">
                  {b.aantal} {b.aantal === 1 ? "factuur" : "facturen"}
                </p>
              </div>
            ))}
          </div>
          {ouderdom.oudste.length > 0 ? (
            <OpenInvoices facturen={ouderdom.oudste}>
              {(f) => (
                <>
                  <strong className={f.dagenTeLaat > 60 ? "text-red-700" : "text-amber-700"}>
                    {f.dagenTeLaat} dagen te laat
                  </strong>{" "}
                  <span className="text-ink-400">(verviel {f.vervaldatum})</span>
                </>
              )}
            </OpenInvoices>
          ) : null}
          {/* Een belronde of een herinnering past hier niet: eerst moeten jullie het eens worden. */}
          {ouderdom.inOverleg.aantal > 0 ? (
            <>
              <h3 className="mt-6 font-serif text-lg text-ink-900">
                In overleg: {formatEuro(ouderdom.inOverleg.cents)}
              </h3>
              <p className="mt-1 text-sm text-ink-500">
                De klant is het hier niet mee eens. Deze facturen tellen niet mee als te laat en krijgen geen herinnering.
              </p>
              <OpenInvoices facturen={ouderdom.inOverleg.facturen}>{(f) => `vervaldatum ${f.vervaldatum}`}</OpenInvoices>
            </>
          ) : null}
        </section>
      ) : null}

      {/* List */}
      <section className="mt-10">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-serif text-xl text-ink-900">Alle facturen</h2>
          <div className="flex items-baseline gap-4">
            {openCents > 0 ? (
              <p className="text-sm text-ink-500">
                Openstaand: <strong className="text-ink-900">{formatEuro(openCents)}</strong>
                {ouderdom.teLaatCents > 0 ? (
                  <span className="text-red-700">
                    {" "}
                    · <strong>{formatEuro(ouderdom.teLaatCents)}</strong> te laat
                  </span>
                ) : null}
              </p>
            ) : null}
            {rows.length > 0 ? (
              <a
                href={`/admin/business/invoices/export.csv${statusFilter ? `?status=${statusFilter}` : ""}`}
                className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
              >
                {statusFilter ? "Exporteer CSV ↓" : "Exporteer CSV, zonder concepten ↓"}
              </a>
            ) : null}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {[
            { k: "", label: "Alle" },
            { k: "draft", label: "Concept" },
            { k: "sent", label: "Verstuurd" },
            { k: "paid", label: "Betaald" },
            { k: "credit", label: "Creditfactuur" },
            { k: "void", label: "Geannuleerd" },
          ].map((f) => {
            const active = (statusFilter ?? "") === f.k;
            return (
              <Link
                key={f.k || "all"}
                href={f.k ? `/admin/business/invoices?status=${f.k}` : "/admin/business/invoices"}
                className={`rounded-full px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.15em] ${
                  active
                    ? "bg-burgundy text-white"
                    : "border border-ink-200 text-ink-600 hover:border-burgundy hover:text-burgundy"
                }`}
              >
                {f.label}
              </Link>
            );
          })}
        </div>

        {rows.length === 0 ? (
          <p className="mt-3 rounded-lg border border-ink-200 bg-white p-6 text-center text-sm text-ink-500">
            {statusFilter ? "Geen facturen met deze status." : "Nog geen facturen aangemaakt."}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {rows.map(({ inv, balance }) => {
              const view = invoiceStatusView(inv.status, "admin", {
                issued: inv.issuedAt !== null,
                isCredit: inv.creditsInvoiceId !== null,
                balance,
                disputed: inv.disputedAt !== null,
              });
              // A draft gets its due date when it is issued.
              const hasDates = !isDraftNumber(inv.number) && (inv.status !== "draft" || inv.issuedAt);
              return (
                <li key={inv.id}>
                  <Link
                    href={`/admin/business/invoices/${inv.id}`}
                    className="flex items-start justify-between gap-3 rounded-lg border border-ink-200 bg-white p-4 hover:border-burgundy/40"
                  >
                    <div className="min-w-0">
                      <p className="font-serif text-base text-ink-900">
                        {inv.creditsInvoiceId ? "Creditfactuur " : ""}
                        {shownInvoiceNumber(inv.number)} · {inv.billToName}
                      </p>
                      <p className="mt-1 text-xs text-ink-500">
                        {fmtDate(inv.periodStart)} – {fmtDate(inv.periodEnd)}
                        {hasDates && !inv.creditsInvoiceId ? ` · Vervalt ${fmtDate(inv.dueDate)}` : ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className="font-mono text-sm text-ink-900">
                        {formatEuro(inv.totalCents)}
                      </span>
                      {inv.status === "sent" && balance.openCents > 0 && balance.openCents !== inv.totalCents ? (
                        <span className="text-xs text-ink-500">nog {formatEuro(balance.openCents)} open</span>
                      ) : null}
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider ${invoiceToneClasses(
                          view.tone,
                        )}`}
                      >
                        {view.label}
                      </span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/** One line per invoice: number, client and what is open, with what matters about it behind. */
function OpenInvoices({
  facturen,
  children,
}: {
  facturen: OpenstaandeFactuur[];
  children: (factuur: OpenstaandeFactuur) => ReactNode;
}) {
  return (
    <ul className="mt-4 divide-y divide-ink-200/60 rounded-lg border border-ink-200 bg-white">
      {facturen.map((f) => (
        <li key={f.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 text-sm">
          <span className="text-ink-900">
            <a href={`/admin/business/invoices/${f.id}`} className="hover:underline">
              {f.nummer}
            </a>{" "}
            <span className="text-ink-600">· {f.klant}</span>
          </span>
          <span className="text-ink-600">
            {formatEuro(f.bedragCents)} · {children(f)}
          </span>
        </li>
      ))}
    </ul>
  );
}
