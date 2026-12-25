/**
 * /admin/business/chef-invoices/[id] — one invoice of a ZZP chef next to the work that was approved
 * for that chef and that nobody paid yet. Approving says which work it pays. Looking is
 * cockpit.read, deciding is payroll.write.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment, type ReactNode } from "react";
import { z } from "zod";

import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { endsBeforeStart, getInvoiceToCheck, tickedAtStart, type OtherInvoice } from "@/lib/domain/chef-invoice-check";
import { sendsInvoices } from "@/lib/domain/chef-invoices";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { r2IsConfigured } from "@/lib/r2";

import { approveAction, decideAction } from "../actions";
import { ApproveForm, Sums } from "./ApproveForm";

export const metadata = { title: "ZZP-factuur", robots: { index: false } };
export const dynamic = "force-dynamic";

const LIST = "/admin/business/chef-invoices";
const day = (d: string | Date) => formatDutchDay(d, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

const STATUS: Record<string, string> = { submitted: "ingediend", approved: "goedgekeurd", paid: "betaald", rejected: "afgewezen" };

export default async function ChefInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("cockpit", "read");
  const { id } = await params;
  const found = z.string().uuid().safeParse(id).success ? await getInvoiceToCheck(id) : null;
  if (!found) notFound();
  const { invoice, alike, approvedWithoutWork, open, waiting, paid, paymentBatch } = found;
  const waits = invoice.status === "submitted";
  const mayDecide = waits && (await hasPermission(session, "payroll", "write"));

  const facts: [string, ReactNode][] = [
    ["Bedrag", formatEuro(invoice.amountCents)],
    ["Periode", periodText(invoice)],
    ["Factuurnummer van de chef", invoice.reference ?? "niet ingevuld"],
    ["Ingediend", invoice.submittedAt ? day(invoice.submittedAt) : "onbekend"],
    ["Opmerking van de chef", invoice.note ?? "geen"],
    [
      "Factuur",
      !invoice.hasFile ? (
        "geen PDF meegestuurd"
      ) : r2IsConfigured() ? (
        <a href={`/api/office-file/chef-invoice/${id}`} target="_blank" rel="noopener noreferrer" className="text-burgundy underline">
          Open de PDF
        </a>
      ) : (
        "PDF bijgevoegd"
      ),
    ],
  ];

  return (
    <div className="mx-auto max-w-5xl">
      <Link href={LIST} className="text-sm text-burgundy hover:underline">
        ← Alle zzp-facturen
      </Link>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Factuur van {invoice.chefName}</h1>
      <p className="mt-1 text-sm text-ink-700">
        {statusText(invoice)}
        {paymentBatch && invoice.status === "approved" ? `. Wordt betaald met ${paymentBatch}` : ""}
      </p>

      {waits ? <Warnings invoice={invoice} alike={alike} waiting={waiting} approvedWithoutWork={approvedWithoutWork} /> : null}

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
        <Card title="De factuur">
          <dl className="space-y-2 text-sm">
            {facts.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4">
                <dt className="shrink-0 text-ink-500">{label}</dt>
                <dd className="min-w-0 break-words text-right text-ink-900">{value}</dd>
              </div>
            ))}
          </dl>
          {waits ? (
            <p className="mt-4 text-xs text-ink-500">
              Dit bedrag typte de chef in, en dit bedrag wordt betaald. Staat er op de factuur een ander totaal, inclusief
              btw? Wijs hem dan af en vraag om een nieuwe.
            </p>
          ) : null}
          {mayDecide ? (
            <details className="mt-4 border-t border-ink-200 pt-4">
              <summary className="cursor-pointer text-sm text-burgundy">Afwijzen, met een reden</summary>
              <form action={decideAction} className="mt-3 space-y-3">
                <input type="hidden" name="id" value={id} />
                <input type="hidden" name="decision" value="rejected" />
                <label className="block">
                  <span className="mb-1 block text-xs text-ink-700">Reden (de chef leest dit)</span>
                  <textarea name="decisionNote" rows={2} maxLength={500} required className={fieldClass} />
                </label>
                <SubmitButton className="rounded-full border border-burgundy/30 px-4 py-2 text-xs font-medium text-burgundy hover:bg-burgundy/10">
                  Afwijzen
                </SubmitButton>
              </form>
            </details>
          ) : null}
          {invoice.status === "rejected" ? (
            <p className="mt-4 text-sm text-ink-700">Reden voor de chef: {invoice.decisionNote ?? "geen reden opgeschreven"}</p>
          ) : null}
        </Card>

        {waits ? (
          <Card title="Goedgekeurd werk dat nog niet is betaald">
            <p className="mb-2 text-xs text-ink-500">
              Bedragen zonder btw. {periodHint(invoice)} Wat je aanvinkt, wordt met deze factuur betaald en komt nergens
              anders meer terug.
            </p>
            <ApproveForm
              invoiceId={id}
              amountCents={invoice.amountCents}
              action={mayDecide ? approveAction : null}
              work={open.map((w) => ({
                key: w.key,
                title: `${day(w.day)} · ${w.clientName ?? "geen klant"}`,
                detail: w.detail,
                chefCents: w.chefCents,
                ticked: tickedAtStart(w, invoice),
              }))}
            />
          </Card>
        ) : invoice.expectedCents !== null ? (
          <Card title="Betaald met deze factuur">
            {paid.length === 0 ? <p className="text-sm text-ink-500">Er is geen werk aangevinkt.</p> : null}
            <ul className="divide-y divide-ink-100">
              {paid.map((p) => (
                <li key={p.id} className="flex justify-between gap-4 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="block text-ink-900">
                      {day(p.day)} · {p.clientName ?? "geen klant"}
                    </span>
                    <span className="block break-words text-xs text-ink-500">{p.detail}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-ink-900">{formatEuro(p.amountCents)}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 border-t border-ink-200 pt-4">
              <Sums amountCents={invoice.amountCents} vatCents={invoice.vatCents} expectedCents={invoice.expectedCents} decided />
            </div>
            {invoice.approvalReason ? (
              <p className="mt-4 text-sm text-ink-700">Reden bij het goedkeuren (alleen voor kantoor): {invoice.approvalReason}</p>
            ) : null}
          </Card>
        ) : invoice.status !== "rejected" ? (
          <Card title="Betaald met deze factuur">
            <p className="text-sm text-ink-700">
              Bij het goedkeuren is niet vastgelegd voor welk werk deze factuur is. Dat werk kan daardoor nog als open staan
              bij een volgende factuur van deze chef.
            </p>
          </Card>
        ) : null}
      </div>
    </div>
  );
}

function statusText(invoice: { status: string; paidAt: Date | null; decidedAt: Date | null; decidedByName: string | null }): string {
  const label = STATUS[invoice.status] ?? "";
  if (invoice.status === "paid") return invoice.paidAt ? `${label} op ${day(invoice.paidAt)}` : label;
  if (!invoice.decidedAt) return label;
  return `${label} op ${day(invoice.decidedAt)}${invoice.decidedByName ? ` door ${invoice.decidedByName}` : ""}`;
}

type Period = { periodFrom: string | null; periodTo: string | null };

function periodText({ periodFrom, periodTo }: Period): string {
  if (periodFrom && periodTo) return `${day(periodFrom)} t/m ${day(periodTo)}`;
  if (periodFrom) return `vanaf ${day(periodFrom)}`;
  return periodTo ? `t/m ${day(periodTo)}` : "niet ingevuld";
}

function periodHint(period: Period): string {
  if (endsBeforeStart(period)) return "De periode van de chef eindigt voor het begin, dus alles is aangevinkt.";
  return period.periodFrom || period.periodTo
    ? "Het werk in de periode van de factuur is al aangevinkt."
    : "De chef vulde geen periode in, dus alles is aangevinkt.";
}

/** So many shifts are named in a warning, the rest is a number. */
const NAMED = 5;

/** What to look at first. */
function Warnings({
  invoice,
  alike,
  waiting,
  approvedWithoutWork,
}: {
  invoice: { employmentType: string | null };
  alike: OtherInvoice[];
  waiting: { hoursId: string; day: string; clientName: string }[];
  approvedWithoutWork: number;
}) {
  const lines: ReactNode[] = [
    ...alike.map((other) => (
      <span key={other.id}>
        Deze chef stuurde nog een factuur{" "}
        {other.sameReference && other.sameDays
          ? "met hetzelfde nummer en over dezelfde dagen"
          : other.sameReference
            ? "met hetzelfde nummer"
            : "over dezelfde dagen"}
        :{" "}
        <Link href={`${LIST}/${other.id}`} className="underline">
          {formatEuro(other.amountCents)}
          {other.reference ? `, ${other.reference}` : ""}, {STATUS[other.status]}
        </Link>
        . Kijk of het niet twee keer hetzelfde is.
      </span>
    )),
    waiting.length > 0 ? (
      <span key="waiting">
        Nog niet goedgekeurd zijn de uren van{" "}
        {waiting.slice(0, NAMED).map((w, i) => (
          <Fragment key={w.hoursId}>
            {i > 0 ? ", " : ""}
            <Link href={`/admin/business/hours/${w.hoursId}`} className="underline">
              {day(w.day)} bij {w.clientName}
            </Link>
          </Fragment>
        ))}
        {waiting.length > NAMED ? ` en nog ${waiting.length - NAMED}` : ""}. Staat zo’n dienst op deze factuur? Keur dan
        eerst de uren goed. Anders blijft de dienst open en wordt hij later nog een keer betaald.
      </span>
    ) : null,
    invoice.employmentType === "both"
      ? "Deze chef werkt ook via payroll. Haal het vinkje weg bij diensten die niet op deze factuur staan: wat is aangevinkt, betaalt payroll niet meer."
      : sendsInvoices(invoice.employmentType)
        ? null
        : "Deze chef staat nu niet als zzp in het systeem. Uren die hieronder open staan, gaan dan ook mee met payroll. Zoek eerst uit hoe deze chef wordt betaald.",
    approvedWithoutWork > 0
      ? `Bij ${approvedWithoutWork === 1 ? "één eerdere factuur" : `${approvedWithoutWork} eerdere facturen`} van deze chef is niet vastgelegd welk werk ermee is betaald. Dat werk kan hieronder nog als open staan. Haal daar dan het vinkje weg.`
      : null,
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return (
    <ul role="alert" className="mt-4 space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-ink-200 bg-white p-5 sm:p-6">
      <h2 className="mb-3 font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">{title}</h2>
      {children}
    </section>
  );
}
