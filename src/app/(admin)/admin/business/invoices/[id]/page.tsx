/**
 * /admin/business/invoices/[id] — one invoice (PR-INVOICE-A5).
 *
 * A draft shows the client as it is now and what is still missing to send it. An issued invoice
 * shows only what stands on it. Buttons are gated by status and invoices.write; the domain
 * re-checks atomically.
 */
import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, btnSecondaryClass, FormField, Input, MoneyInput, Select } from "@/components/forms/Fields";
import { db } from "@/lib/db/client";
import { invoices } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { invoiceStatusView, invoiceToneClasses, isDraftNumber, vatLabel } from "@/lib/invoice-labels";
import { invoiceTotals } from "@/lib/invoice-totals";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { shownAnswer } from "@/lib/portal-answers";
import { detailsForIssue, missingToSendAgain, type MissingDetail } from "@/lib/domain/invoice-issue";
import { BTW_TARIEVEN, HANDMATIGE_SOORTEN, SOORT_LABEL, listInvoiceLines } from "@/lib/domain/invoice-lines";

import { AnswerNote } from "../../AnswerNote";
import {
  addLineAction,
  markPaidAction,
  removeLineAction,
  sendInvoiceAction,
  sentByHandAction,
  voidInvoiceAction,
} from "../actions";
import { INVOICE_ANSWERS } from "../answers";

export const metadata = { title: "Factuur", robots: { index: false } };
export const dynamic = "force-dynamic";

function fmtDate(d: Date | string | null): string {
  if (!d) return "—";
  return formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
}

export default async function InvoiceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const session = await requirePermission("invoices", "read");
  const mayWrite = await hasPermission(session, "invoices", "write");
  const { id } = await params;
  const sp = await searchParams;

  const [inv] = await db.select().from(invoices).where(eq(invoices.id, id)).limit(1);
  if (!inv) notFound();

  const lines = await listInvoiceLines(inv.id);
  // Until it is issued: no number, no dates, and the details of the client as they are now.
  const draft = inv.status === "draft" && !inv.issuedAt ? await detailsForIssue(inv) : null;
  const mayChange = mayWrite && draft !== null;
  const billTo = draft?.billTo ?? inv;
  const computed = invoiceTotals(lines);
  const totals = draft ? computed : inv;

  const view = invoiceStatusView(inv.status, "admin", Boolean(inv.issuedAt));
  const notLeft = inv.status === "draft" && !draft;
  const canSend = mayWrite && (inv.status === "draft" || inv.status === "sent");
  const canPay = mayWrite && inv.status === "sent";
  const missing = !canSend ? [] : draft ? draft.missing : await missingToSendAgain(inv);

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/admin/business/invoices" className="text-sm text-burgundy hover:underline">
        ← Alle facturen
      </Link>

      <div className="mt-3 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-serif text-4xl text-ink-900">{isDraftNumber(inv.number) ? "Concept" : `Factuur ${inv.number}`}</h1>
          <p className="mt-1 text-sm text-ink-500">{billTo.billToName}</p>
        </div>
        <span
          className={`mt-2 shrink-0 rounded-full border px-3 py-1 text-[11px] font-medium uppercase tracking-wider ${invoiceToneClasses(
            view.tone,
          )}`}
        >
          {view.label}
        </span>
      </div>

      <AnswerNote answer={shownAnswer(INVOICE_ANSWERS, sp)} />

      {/* Wat gebeurt er nu? */}
      <p className="mt-4 rounded-lg border border-ink-200 bg-bg-gray px-4 py-3 text-sm text-ink-700">
        <span className="font-medium text-ink-900">Wat gebeurt er nu? </span>
        {view.next}
      </p>
      {missing.length > 0 ? (
        <StillNeeded
          title={draft ? "Nog nodig om te versturen" : "Nog nodig om opnieuw te versturen"}
          missing={missing}
          clientId={inv.clientId}
          maySettings={await hasPermission(session, "settings", "write")}
        />
      ) : null}

      {/* Meta + bill-to */}
      <section className="mt-6 grid gap-6 rounded-lg border border-ink-200 bg-white p-6 sm:grid-cols-2">
        <div>
          <h2 className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            Gegevens
          </h2>
          <dl className="mt-2 space-y-1 text-sm text-ink-700">
            <Row k="Periode" v={`${fmtDate(inv.periodStart)} – ${fmtDate(inv.periodEnd)}`} />
            {draft ? (
              <>
                <Row k="Factuurdatum" v="De dag van versturen" />
                <Row k="Vervaldatum" v={`${draft.termDays} dagen later`} />
              </>
            ) : isDraftNumber(inv.number) ? null : (
              <>
                <Row k="Factuurdatum" v={fmtDate(inv.issueDate)} />
                <Row k="Vervaldatum" v={fmtDate(inv.dueDate)} />
              </>
            )}
            {inv.sentAt ? <Row k="Verstuurd" v={fmtDate(inv.sentAt)} /> : null}
            {inv.paidAt ? <Row k="Betaald" v={fmtDate(inv.paidAt)} /> : null}
          </dl>
        </div>
        <div>
          <h2 className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            Aan
          </h2>
          <div className="mt-2 space-y-0.5 text-sm text-ink-700">
            <p className="font-medium text-ink-900">{billTo.billToName}</p>
            {billTo.billToAddress ? <p>{billTo.billToAddress}</p> : null}
            {billTo.billToEmail ? <p>{billTo.billToEmail}</p> : null}
            {billTo.billToKvk ? <p>KVK {billTo.billToKvk}</p> : null}
            {billTo.billToBtw ? <p>BTW {billTo.billToBtw}</p> : null}
          </div>
        </div>
      </section>

      {/* Lines */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
          Regels
        </h2>
        <ul className="mt-3 divide-y divide-ink-100">
          {lines.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 text-ink-700">
                {l.description}
                {l.kind !== "hours" ? (
                  <span className="ml-2 rounded-full bg-bg-gray px-2 py-0.5 font-ui text-[10px] uppercase tracking-wider text-ink-500">
                    {l.soortLabel}
                  </span>
                ) : null}
                {l.vatRateBps !== 2100 ? (
                  <span className="ml-2 text-xs text-ink-500">Btw {vatLabel(l)}</span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-3">
                <span className={`font-mono ${l.amountCents < 0 ? "text-emerald-700" : "text-ink-900"}`}>
                  {formatEuro(l.amountCents)}
                </span>
                {mayChange && l.removable ? (
                  <AnswerForm action={removeLineAction} className="max-w-52 space-y-1 text-right">
                    <input type="hidden" name="lineId" value={l.id} />
                    <input type="hidden" name="invoiceId" value={inv.id} />
                    <button
                      type="submit"
                      className="font-ui text-[10px] uppercase tracking-wider text-ink-500 hover:text-red-700"
                      aria-label={`Verwijder ${l.description}`}
                    >
                      verwijderen
                    </button>
                  </AnswerForm>
                ) : null}
              </span>
            </li>
          ))}
        </ul>

        {/* Wat geen gewerkt uur is: no-show, reiskosten, materiaal, een vergoeding of een korting. */}
        {mayChange ? (
          <AnswerForm action={addLineAction} className="mt-4 grid gap-3 border-t border-ink-200 pt-4 sm:grid-cols-6">
            <input type="hidden" name="invoiceId" value={inv.id} />
            <div className="sm:col-span-2">
              <FormField label="Soort" htmlFor="kind">
                <Select id="kind" name="kind" defaultValue="fee">
                  {HANDMATIGE_SOORTEN.map((k) => (
                    <option key={k} value={k}>
                      {SOORT_LABEL[k]}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <div className="sm:col-span-4">
              <FormField label="Omschrijving" htmlFor="description">
                <Input id="description" name="description" required placeholder="bv. no-show 12 juli, reiskosten Utrecht" />
              </FormField>
            </div>
            <div className="sm:col-span-2">
              <FormField label="Bedrag in euro, excl. btw" htmlFor="amountEur" hint="Een korting begint met een min: -50,00.">
                <MoneyInput id="amountEur" name="amountEur" inputMode="text" required placeholder="0,00" />
              </FormField>
            </div>
            <div className="sm:col-span-2">
              <FormField label="Btw" htmlFor="vat">
                <Select id="vat" name="vat" defaultValue="2100">
                  {BTW_TARIEVEN.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <div className="self-start sm:col-span-2 sm:pt-5">
              <button type="submit" className={btnClass}>Regel toevoegen</button>
            </div>
            <p className="col-span-full text-xs text-ink-500">
              Urenregels komen uit de urenregistratie en kun je hier niet weghalen.
            </p>
          </AnswerForm>
        ) : null}

        <dl className="mt-4 space-y-1 border-t border-ink-200 pt-4 text-sm">
          <Row k="Subtotaal (excl. btw)" v={formatEuro(totals.subtotalCents)} mono />
          {/* An invoice from before one way of adding up can be a cent apart. What it says stays. */}
          {computed.vatCents === totals.vatCents ? (
            computed.perRate.map((group) => (
              <Row
                key={vatLabel(group)}
                k={`Btw ${vatLabel(group)} over ${formatEuro(group.baseCents)}`}
                v={formatEuro(group.vatCents)}
                mono
              />
            ))
          ) : (
            <Row k="Btw" v={formatEuro(totals.vatCents)} mono />
          )}
          <div className="flex items-center justify-between pt-1 font-semibold text-ink-900">
            <dt>Totaal</dt>
            <dd className="font-mono">{formatEuro(totals.totalCents)}</dd>
          </div>
        </dl>
      </section>

      {/* Actions */}
      {canSend || canPay ? (
        <section className="mt-6 flex flex-wrap items-center gap-3">
          {canSend ? (
            <form action={sendInvoiceAction}>
              <input type="hidden" name="invoiceId" value={inv.id} />
              <input type="hidden" name="sentAt" value={inv.sentAt?.toISOString() ?? ""} />
              <button type="submit" className={btnClass}>
                {inv.status === "sent" || notLeft ? "Opnieuw versturen" : "Verstuur naar klant"}
              </button>
            </form>
          ) : null}
          {mayWrite && notLeft ? (
            <form action={sentByHandAction}>
              <input type="hidden" name="invoiceId" value={inv.id} />
              <button type="submit" className={btnSecondaryClass}>Ik heb hem zelf verstuurd</button>
            </form>
          ) : null}
          {canPay ? (
            <form action={markPaidAction}>
              <input type="hidden" name="invoiceId" value={inv.id} />
              <button
                type="submit"
                className="rounded-full border border-emerald-300 bg-emerald-50 px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-emerald-800 hover:bg-emerald-100"
              >
                Markeer als betaald
              </button>
            </form>
          ) : null}
          {mayChange ? (
            <form action={voidInvoiceAction} className="flex items-center gap-2">
              <input type="hidden" name="invoiceId" value={inv.id} />
              <Input name="reason" placeholder="Reden (optioneel)" aria-label="Reden om te annuleren" />
              <button type="submit" className={btnSecondaryClass}>Annuleer</button>
            </form>
          ) : null}
          <p className="w-full text-xs text-ink-500">
            {draft
              ? "Bij het versturen krijgt de factuur zijn nummer en de datum van die dag. Daarna verandert er niets meer aan."
              : "Deze factuur staat vast. Klopt er iets niet, maak dan een creditfactuur."}
          </p>
        </section>
      ) : null}
    </div>
  );
}

const WHERE: Record<MissingDetail["where"], string> = {
  company: "Bij onze bedrijfsgegevens",
  client: "Bij de klant",
  invoice: "Op deze factuur",
};

/** What has to be filled in before this invoice can go, each with the page to do it on. */
function StillNeeded({
  title,
  missing,
  clientId,
  maySettings,
}: {
  title: string;
  missing: MissingDetail[];
  clientId: string;
  maySettings: boolean;
}) {
  const places: { where: MissingDetail["where"]; href?: string }[] = [
    { where: "company", href: maySettings ? "/admin/business/bedrijfsgegevens" : undefined },
    { where: "client", href: `/admin/business/clients/${clientId}` },
    { where: "invoice" },
  ];
  return (
    <section className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <h2 className="font-medium">{title}</h2>
      <ul className="mt-1 space-y-1">
        {places.map(({ where, href }) => {
          const here = missing.filter((detail) => detail.where === where).map((detail) => detail.what);
          if (here.length === 0) return null;
          return (
            <li key={where}>
              {href ? <Link href={href} className="underline">{WHERE[where]}</Link> : WHERE[where]}: {here.join(", ")}.
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-ink-500">{k}</dt>
      <dd className={mono ? "font-mono text-ink-900" : "text-ink-900"}>{v}</dd>
    </div>
  );
}
