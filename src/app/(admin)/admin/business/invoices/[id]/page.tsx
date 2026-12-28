/**
 * /admin/business/invoices/[id] — one invoice (PR-INVOICE-A5).
 *
 * A draft shows the client as it is now and what is still missing to send it. An issued invoice
 * shows only what stands on it, as the PDF and the mail do (`invoiceView`). What is around it (who gets
 * the mail, payments, reminders, crediting) is in `_sections.tsx`. Buttons are gated by status and
 * invoices.write; the domain re-checks atomically.
 */
import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { InvoicePaper } from "@/components/invoices/InvoicePaper";
import { btnClass, btnSecondaryClass, FormField, Input, MoneyInput, Select } from "@/components/forms/Fields";
import { db } from "@/lib/db/client";
import { invoices } from "@/lib/db/schema";
import { invoiceStatusView, invoiceToneClasses } from "@/lib/invoice-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { shownAnswer } from "@/lib/portal-answers";
import { resolveRecipients } from "@/lib/domain/client-recipients";
import { balanceOf } from "@/lib/domain/invoice-balance";
import { correctedSince, correctionsElsewhere, creditableLines, creditsOf, mayBeCredited } from "@/lib/domain/invoice-credit";
import { detailsForIssue, missingToSendAgain, originalOf, viewOfInvoice, type MissingDetail } from "@/lib/domain/invoice-issue";
import { BTW_TARIEVEN, HANDMATIGE_SOORTEN, MAX_ORDER_NUMBER, SOORT_LABEL, listInvoiceLines } from "@/lib/domain/invoice-lines";
import { listPayments } from "@/lib/domain/invoice-payments";
import { nextReminder } from "@/lib/domain/invoice-reminders";

import { AnswerNote } from "../../AnswerNote";
import {
  addLineAction,
  removeLineAction,
  sendInvoiceAction,
  sentByHandAction,
  setOrderNumberAction,
  voidInvoiceAction,
} from "../actions";
import { INVOICE_ANSWERS } from "../answers";
import { CreditLinks, CreditSection, FollowUpSection, fmtDate, MailGoesTo, MoneySection } from "./_sections";

export const metadata = { title: "Factuur", robots: { index: false } };
export const dynamic = "force-dynamic";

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
  const isCredit = inv.creditsInvoiceId !== null;
  const mayCancel = mayWrite && draft !== null;
  // The lines of a credit invoice are those of the first one.
  const mayChange = mayCancel && !isCredit;
  const paper = await viewOfInvoice(inv);
  const hasPdf = inv.status !== "void" && (draft !== null || inv.seller !== null);

  const balance = await balanceOf(inv.id);
  const credits = await creditsOf(inv.id);
  const withClient = !isCredit && ["sent", "paid"].includes(inv.status);
  const isOpen = inv.status === "sent" && !isCredit && balance.openCents > 0;
  const creditable = mayWrite && mayBeCredited(inv) && !credits.some((c) => c.isDraft) ? await creditableLines(inv.id) : [];

  const takenBackForGood = isCredit && !inv.creditFreesWork && inv.status !== "void";
  const leftOver = takenBackForGood ? await correctionsElsewhere(inv.id) : [];

  const view = invoiceStatusView(inv.status, "admin", {
    issued: inv.issuedAt !== null,
    isCredit,
    balance,
    disputed: inv.disputedAt !== null,
  });
  const notLeft = inv.status === "draft" && !draft;
  const canSend = mayWrite && (inv.status === "draft" || isOpen);
  const missing = !canSend ? [] : draft ? draft.missing : await missingToSendAgain(inv);

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/admin/business/invoices" className="text-sm text-burgundy hover:underline">
        ← Alle facturen
      </Link>

      <div className="mt-3 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-serif text-4xl text-ink-900">{paper.heading}</h1>
          <p className="mt-1 text-sm text-ink-500">{paper.billTo.name}</p>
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

      <CreditLinks invoice={inv} original={await originalOf(inv)} credits={credits} leftOver={leftOver} />
      {canSend ? <MailGoesTo {...await resolveRecipients(inv.clientId, "invoice_sent")} /> : null}

      {hasPdf ? (
        <p className="mt-4 text-sm">
          <a href={`/api/invoice/${inv.id}/pdf`} target="_blank" rel="noopener" className="text-burgundy underline">
            {draft ? "Bekijk het concept als PDF" : "Open de PDF"}
          </a>
        </p>
      ) : null}

      <InvoicePaper
        view={paper}
        moreFacts={[
          ...(draft
            ? [
                { label: "Factuurdatum", value: "De dag van versturen" },
                ...(isCredit ? [] : [{ label: "Vervaldatum", value: `${draft.termDays} dagen later` }]),
              ]
            : []),
          ...(inv.sentAt ? [{ label: "Verstuurd", value: fmtDate(inv.sentAt) }] : []),
          ...(inv.paidAt ? [{ label: "Betaald", value: fmtDate(inv.paidAt) }] : []),
        ]}
        beside={(lineId) => {
          const line = lines.find((l) => l.id === lineId);
          return mayChange && line?.removable ? (
            <AnswerForm action={removeLineAction} className="max-w-52 space-y-1 text-right">
              <input type="hidden" name="lineId" value={line.id} />
              <input type="hidden" name="invoiceId" value={inv.id} />
              <button
                type="submit"
                className="font-ui text-[10px] uppercase tracking-wider text-ink-500 hover:text-red-700"
                aria-label={`Verwijder ${line.description}`}
              >
                verwijderen
              </button>
            </AnswerForm>
          ) : null;
        }}
      >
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
              Uren, toeslagen en correcties komen uit de urenregistratie en kun je hier niet weghalen.
            </p>
          </AnswerForm>
        ) : null}

        {mayChange ? (
          <AnswerForm action={setOrderNumberAction} className="mt-4 flex flex-wrap items-end gap-3 border-t border-ink-200 pt-4">
            <input type="hidden" name="invoiceId" value={inv.id} />
            <div className="min-w-56 flex-1">
              <FormField
                label="Ordernummer van de klant"
                htmlFor="orderNumber"
                hint="Staat op de factuur, in de mail en in de export. Leeg laten mag."
              >
                <Input id="orderNumber" name="orderNumber" defaultValue={inv.clientReference ?? ""} maxLength={MAX_ORDER_NUMBER} />
              </FormField>
            </div>
            <button type="submit" className={btnSecondaryClass}>Ordernummer opslaan</button>
          </AnswerForm>
        ) : null}
      </InvoicePaper>

      {/* Actions */}
      {canSend ? (
        <section className="mt-6 flex flex-wrap items-center gap-3">
          <form action={sendInvoiceAction}>
            <input type="hidden" name="invoiceId" value={inv.id} />
            <input type="hidden" name="sentAt" value={inv.sentAt?.toISOString() ?? ""} />
            <input type="hidden" name="totalCents" value={paper.totalCents} />
            <button type="submit" className={btnClass}>{draft ? "Verstuur naar klant" : "Opnieuw versturen"}</button>
          </form>
          {notLeft ? (
            <form action={sentByHandAction}>
              <input type="hidden" name="invoiceId" value={inv.id} />
              <button type="submit" className={btnSecondaryClass}>Ik heb hem zelf verstuurd</button>
            </form>
          ) : null}
          {mayCancel ? (
            <form action={voidInvoiceAction} className="flex items-center gap-2">
              <input type="hidden" name="invoiceId" value={inv.id} />
              <Input name="reason" placeholder="Reden (optioneel)" aria-label="Reden om te annuleren" />
              <button type="submit" className={btnSecondaryClass}>Annuleer</button>
            </form>
          ) : null}
          <p className="w-full text-xs text-ink-500">
            {draft
              ? `Bij het versturen krijgt de ${isCredit ? "creditfactuur" : "factuur"} zijn nummer en de datum van die dag. Daarna verandert er niets meer aan.`
              : `Deze ${isCredit ? "creditfactuur staat vast." : "factuur staat vast. Klopt er iets niet, maak dan een creditfactuur."}`}
          </p>
        </section>
      ) : null}

      {withClient ? <MoneySection invoice={inv} balance={balance} payments={await listPayments(inv.id)} mayWrite={mayWrite} /> : null}
      {isOpen || (withClient && inv.disputedAt) ? <FollowUpSection invoice={inv} mayWrite={mayWrite} reminder={mayWrite ? await nextReminder(inv.id) : null} /> : null}
      {creditable.length > 0 ? <CreditSection invoiceId={inv.id} lines={creditable} corrected={await correctedSince(creditable)} /> : null}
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
