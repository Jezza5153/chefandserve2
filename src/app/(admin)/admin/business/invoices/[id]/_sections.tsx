/**
 * The parts of the invoice page around the invoice itself: who gets the mail, what came in and what is
 * still open, what holds back the reminders, and taking it back with a credit invoice.
 *
 * The buttons are only here for who may use them; the rules are in the domain, which looks again.
 */
import Link from "next/link";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, btnSecondaryClass, Checkbox, FormField, Input, MoneyInput, Textarea } from "@/components/forms/Fields";
import type { invoiceLines, invoices } from "@/lib/db/schema";
import type { Recipients } from "@/lib/domain/client-recipients";
import type { InvoiceBalance } from "@/lib/domain/invoice-balance";
import type { correctionsElsewhere, creditsOf } from "@/lib/domain/invoice-credit";
import type { listPayments } from "@/lib/domain/invoice-payments";
import { MAX_AANMANINGEN, type nextReminder } from "@/lib/domain/invoice-reminders";
import { amsterdamDayKey, formatDutchDay } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { shownInvoiceNumber } from "@/lib/invoice-labels";

import {
  addPaymentAction,
  closeDisputeAction,
  creditAction,
  markPaidAction,
  openDisputeAction,
  pauseRemindersAction,
  reversePaymentAction,
  sendReminderAction,
} from "../actions";

type Invoice = typeof invoices.$inferSelect;

export const fmtDate = (d: Date | string) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });

const boxClass = "mt-6 rounded-lg border border-ink-200 bg-white p-5 sm:p-6";
const summaryClass = "cursor-pointer text-sm text-burgundy hover:underline";

function Title({ children }: { children: string }) {
  return <h2 className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">{children}</h2>;
}

/** To whom the mail of the button really goes. */
export function MailGoesTo({ to, because }: Pick<Recipients, "to" | "because">) {
  if (to.length === 0) {
    return (
      <p className="mt-4 text-sm text-amber-800">
        Er is geen e-mailadres voor facturen. Vul er een in bij de klant, anders kan de mail niet weg.
      </p>
    );
  }
  const who = new Intl.ListFormat("nl-NL").format(to);
  return because === "contact" ? (
    <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      Let op: facturen gaan nu naar {who}, want er is een contactpersoon voor facturen.
    </p>
  ) : (
    <p className="mt-4 text-sm text-ink-700">De mail gaat naar {who}.</p>
  );
}

/** The invoice that this credit invoice takes back, or the credit invoices of this one. */
export function CreditLinks({
  invoice,
  original,
  credits,
  leftOver,
}: {
  invoice: Invoice;
  original: { id: string; number: string } | null | undefined;
  credits: Awaited<ReturnType<typeof creditsOf>>;
  leftOver: Awaited<ReturnType<typeof correctionsElsewhere>>;
}) {
  const link = (id: string, text: string) => (
    <Link href={`/admin/business/invoices/${id}`} className="text-burgundy underline">
      {text}
    </Link>
  );
  if (original) {
    const freed = invoice.issuedAt ? "Het werk kan opnieuw op een factuur." : "Na het versturen kan het werk opnieuw op een factuur.";
    return (
      <>
        <p className="mt-4 text-sm text-ink-700">
          Hoort bij {link(original.id, `factuur ${original.number}`)}.
          {invoice.notes ? ` Reden, alleen voor kantoor: ${invoice.notes}.` : ""}
          {invoice.status === "void" ? "" : ` ${invoice.creditFreesWork ? freed : "Het werk komt niet opnieuw op een factuur."}`}
        </p>
        {leftOver.map((other) => (
          <p key={other.id} className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Let op: op {link(other.id, other.isDraft ? "een conceptfactuur" : `factuur ${other.number}`)} staat nog een correctie van deze uren.{" "}
            {other.isDraft
              ? "Verstuur eerst deze creditfactuur. Annuleer daarna dat concept en maak het opnieuw: dan staat de correctie er niet meer op."
              : "Die blijft gelden. Neem die regel daar ook terug met een creditfactuur."}
          </p>
        ))}
      </>
    );
  }
  if (credits.length === 0) return null;
  return (
    <ul className="mt-4 space-y-1 text-sm text-ink-700">
      {credits.map((credit) => (
        <li key={credit.id}>
          {credit.isDraft ? "Er staat een creditfactuur klaar die nog niet is verstuurd: " : "Gecrediteerd met "}
          {link(credit.id, shownInvoiceNumber(credit.number))} ({formatEuro(credit.totalCents)})
        </li>
      ))}
    </ul>
  );
}

/** What came in, what is still open, and the forms to add a payment or take one back. */
export function MoneySection({
  invoice,
  balance,
  payments,
  mayWrite,
}: {
  invoice: Invoice;
  balance: InvoiceBalance;
  payments: Awaited<ReturnType<typeof listPayments>>;
  mayWrite: boolean;
}) {
  const today = amsterdamDayKey(new Date());
  const { openCents, creditedCents, receivedCents } = balance;
  const mayBook = mayWrite && ["sent", "paid"].includes(invoice.status);
  const onThisInvoice = (
    <>
      <input type="hidden" name="invoiceId" value={invoice.id} />
      <input type="hidden" name="openCents" value={openCents} />
    </>
  );
  return (
    <section className={boxClass}>
      <Title>Betaling</Title>
      <dl className="mt-3 space-y-1.5 text-sm">
        {[
          { label: "Factuur", cents: invoice.totalCents },
          ...(creditedCents !== 0 ? [{ label: "Gecrediteerd", cents: -creditedCents }] : []),
          ...(receivedCents !== 0 ? [{ label: "Ontvangen", cents: -receivedCents }] : []),
        ].map((row) => (
          <div key={row.label} className="flex justify-between gap-4">
            <dt className="text-ink-500">{row.label}</dt>
            <dd className="tabular-nums text-ink-900">{formatEuro(row.cents)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-ink-200 pt-2 font-semibold text-ink-900">
          <dt>{openCents < 0 ? "Krijgt de klant terug" : "Staat nog open"}</dt>
          <dd className="tabular-nums">{formatEuro(Math.abs(openCents))}</dd>
        </div>
      </dl>

      {payments.length > 0 ? (
        <ul className="mt-4 divide-y divide-ink-200/60 border-t border-ink-200">
          {payments.map((payment) => (
            <li key={payment.id} className="flex items-start justify-between gap-4 py-2.5 text-sm">
              <div className="min-w-0">
                <p className={payment.reversedAt ? "text-ink-500 line-through" : "text-ink-900"}>
                  {payment.amountCents < 0 ? "Terugbetaald" : "Ontvangen"} op {fmtDate(payment.receivedOn)}
                </p>
                <p className="mt-0.5 break-words text-xs text-ink-500">
                  {[
                    payment.note,
                    payment.enteredBy ? `ingevuld door ${payment.enteredBy}` : null,
                    payment.reversedAt ? `teruggedraaid op ${fmtDate(payment.reversedAt)}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="flex shrink-0 items-start gap-3">
                <span className={`tabular-nums ${payment.reversedAt ? "text-ink-500 line-through" : "text-ink-900"}`}>
                  {formatEuro(payment.amountCents)}
                </span>
                {mayBook && !payment.reversedAt ? (
                  <form action={reversePaymentAction}>
                    <input type="hidden" name="invoiceId" value={invoice.id} />
                    <input type="hidden" name="paymentId" value={payment.id} />
                    <button
                      type="submit"
                      className="font-ui text-[10px] uppercase tracking-wider text-ink-500 hover:text-red-700"
                      aria-label={`Draai ${formatEuro(payment.amountCents)} van ${fmtDate(payment.receivedOn)} terug`}
                    >
                      terugdraaien
                    </button>
                  </form>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {mayBook && openCents > 0 ? (
        <form action={markPaidAction} className="mt-4 flex flex-wrap items-end gap-3 border-t border-ink-200 pt-4">
          {onThisInvoice}
          <FormField label="Binnengekomen op" htmlFor="paidOn">
            <Input id="paidOn" name="receivedOn" type="date" required defaultValue={today} max={today} />
          </FormField>
          <button
            type="submit"
            className="rounded-full border border-emerald-300 bg-emerald-50 px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-emerald-800 hover:bg-emerald-100"
          >
            Markeer als betaald
          </button>
          <p className="w-full text-xs text-ink-500">Boekt alles wat nog openstaat: {formatEuro(openCents)}.</p>
        </form>
      ) : null}

      {mayBook ? (
        <details className="mt-4 border-t border-ink-200 pt-4" open={openCents < 0}>
          <summary className={summaryClass}>{openCents < 0 ? "Een terugbetaling boeken" : "Een ander bedrag boeken"}</summary>
          {/* Empty again after every payment, so what was typed cannot be booked twice. */}
          <AnswerForm key={payments.length} action={addPaymentAction} className="mt-3 grid gap-3 sm:grid-cols-6">
            {onThisInvoice}
            <div className="sm:col-span-2">
              <FormField label="Bedrag in euro" htmlFor="paymentEur" hint={`Betaalde je geld terug? Begin met een min: -50,00.${openCents < 0 ? "" : " Dat bedrag staat daarna weer open."}`}>
                <MoneyInput id="paymentEur" name="amountEur" inputMode="text" required placeholder="0,00" />
              </FormField>
            </div>
            <div className="sm:col-span-2">
              <FormField label="Op" htmlFor="partOn">
                <Input id="partOn" name="receivedOn" type="date" required defaultValue={today} max={today} />
              </FormField>
            </div>
            <div className="sm:col-span-6">
              <FormField label="Notitie" htmlFor="paymentNote" hint="Alleen voor kantoor. Verplicht als je geld terugbetaalt.">
                <Input id="paymentNote" name="note" maxLength={500} />
              </FormField>
            </div>
            <div className="sm:col-span-6">
              <Checkbox name="moreIsRight" label="Er kwam meer binnen dan openstond" />
            </div>
            <div className="sm:col-span-6">
              <button type="submit" className={btnSecondaryClass}>Boek dit bedrag</button>
            </div>
          </AnswerForm>
        </details>
      ) : null}
    </section>
  );
}

type Reminder = Awaited<ReturnType<typeof nextReminder>>;

/** Why there is no button, for as far as the page does not say it already. */
function whyNoReminder(reminder: Exclude<Reminder, { ok: true }>): string | null {
  if (reminder.error === "too_soon") return `De volgende herinnering kan vanaf ${fmtDate(reminder.from)}.`;
  if (reminder.error === "not_late") return "De factuur is nog niet te laat. Een herinnering kan vanaf de dag na de vervaldatum.";
  if (reminder.error === "enough") return `Na ${MAX_AANMANINGEN} herinneringen gaat er geen meer uit. Neem zelf contact op met de klant.`;
  return null;
}

/** Reminders, and what holds them back. */
export function FollowUpSection({ invoice, mayWrite, reminder }: { invoice: Invoice; mayWrite: boolean; reminder: Reminder | null }) {
  const today = amsterdamDayKey(new Date());
  const { reminderCount, lastReminderAt, remindersPausedUntil, disputedAt, disputeReason } = invoice;
  const paused = remindersPausedUntil !== null && remindersPausedUntil >= today;
  const onThisInvoice = <input type="hidden" name="invoiceId" value={invoice.id} />;
  return (
    <section className={boxClass}>
      <Title>Opvolging</Title>
      <div className="mt-3 space-y-1 text-sm text-ink-700">
        <p>
          {reminderCount > 0 && lastReminderAt
            ? `${reminderCount === 1 ? "Eén herinnering verstuurd" : `${reminderCount} herinneringen verstuurd`}, de laatste op ${fmtDate(lastReminderAt)}.`
            : "Nog geen herinnering verstuurd."}
        </p>
        {disputedAt ? (
          <p>
            In overleg sinds {fmtDate(disputedAt)}: {disputeReason}
          </p>
        ) : null}
        {paused ? <p>Er gaan geen herinneringen uit tot en met {fmtDate(remindersPausedUntil)}.</p> : null}
        {reminder && !reminder.ok && whyNoReminder(reminder) ? <p>{whyNoReminder(reminder)}</p> : null}
      </div>

      {reminder?.ok ? (
        <details className="mt-4 border-t border-ink-200 pt-4">
          <summary className={summaryClass}>Stuur nu een herinnering</summary>
          <form action={sendReminderAction} className="mt-3 space-y-3">
            {onThisInvoice}
            <p className="text-sm text-ink-700">
              Herinnering {reminder.next.nummer} van {MAX_AANMANINGEN}, naar {new Intl.ListFormat("nl-NL").format(reminder.next.aan)}. De factuur is{" "}
              {reminder.next.dagenTeLaat === 1 ? "1 dag" : `${reminder.next.dagenTeLaat} dagen`} te laat en er staat {formatEuro(reminder.next.openCents)} open.
            </p>
            <div className="rounded-lg border border-ink-200 bg-bg-gray px-4 py-3 text-sm text-ink-700">
              <p className="font-medium text-ink-900">{reminder.next.onderwerp}</p>
              <p className="mt-2 whitespace-pre-line">{reminder.next.tekst}</p>
            </div>
            <button type="submit" className={btnSecondaryClass}>Verstuur herinnering</button>
          </form>
        </details>
      ) : null}

      {mayWrite && disputedAt ? (
        <AnswerForm action={closeDisputeAction} className="mt-4 space-y-3 border-t border-ink-200 pt-4">
          {onThisInvoice}
          <FormField label="Wat is er afgesproken?" htmlFor="outcome" hint="Alleen voor kantoor.">
            <Textarea id="outcome" name="outcome" required rows={2} maxLength={1000} />
          </FormField>
          <button type="submit" className={btnSecondaryClass}>Sluit het overleg af</button>
        </AnswerForm>
      ) : null}
      {mayWrite && !disputedAt ? (
        <details className="mt-4 border-t border-ink-200 pt-4">
          <summary className={summaryClass}>De klant is het er niet mee eens</summary>
          <AnswerForm action={openDisputeAction} className="mt-3 space-y-3">
            {onThisInvoice}
            <FormField label="Waar gaat het over?" htmlFor="disputeReason" hint="Alleen voor kantoor. Er gaan geen herinneringen uit tot je het overleg afsluit.">
              <Textarea id="disputeReason" name="reason" required rows={2} maxLength={1000} />
            </FormField>
            <button type="submit" className={btnSecondaryClass}>Zet in overleg</button>
          </AnswerForm>
        </details>
      ) : null}
      {mayWrite && paused ? (
        <AnswerForm action={pauseRemindersAction} className="mt-4 border-t border-ink-200 pt-4">
          {onThisInvoice}
          <input type="hidden" name="resume" value="1" />
          <button type="submit" className={btnSecondaryClass}>Laat herinneringen weer gaan</button>
        </AnswerForm>
      ) : null}
      {mayWrite && !paused ? (
        <details className="mt-4 border-t border-ink-200 pt-4">
          <summary className={summaryClass}>De klant betaalt later</summary>
          <AnswerForm action={pauseRemindersAction} className="mt-3 flex flex-wrap items-end gap-3">
            {onThisInvoice}
            <FormField label="Geen herinneringen tot en met" htmlFor="until">
              <Input id="until" name="until" type="date" required min={today} />
            </FormField>
            <button type="submit" className={btnSecondaryClass}>Pauzeer herinneringen</button>
          </AnswerForm>
        </details>
      ) : null}
    </section>
  );
}

/** Which lines to take back, and whether the work may be billed again. */
export function CreditSection({
  invoiceId,
  lines,
  corrected,
}: {
  invoiceId: string;
  lines: (typeof invoiceLines.$inferSelect)[];
  /** The hours of the lines that were corrected after this invoice was made. */
  corrected: ReadonlyMap<string, string>;
}) {
  return (
    <section className={boxClass}>
      <details>
        <summary className={summaryClass}>Klopt er iets niet? Maak een creditfactuur</summary>
        <AnswerForm action={creditAction} className="mt-4 space-y-4">
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <p className="text-sm text-ink-700">
            Deze factuur blijft zoals hij is. Je maakt een concept met de gekozen regels in min, kijkt het na en
            verstuurt het zoals elke factuur.
          </p>
          <fieldset>
            <legend className="font-ui text-[11px] font-medium text-ink-700">Regels die je terugneemt</legend>
            <ul className="mt-2 space-y-2">
              {lines.map((line) => (
                <li key={line.id} className="text-sm">
                  <div className="flex items-start justify-between gap-4">
                    <Checkbox name="lineId" value={line.id} defaultChecked label={line.description} />
                    <span className="shrink-0 tabular-nums text-ink-900">{formatEuro(line.amountCents)}</span>
                  </div>
                  {corrected.has(line.id) ? (
                    <p className="mt-1 text-[11px] text-amber-800">
                      Deze uren zijn na deze factuur gecorrigeerd. Neem je de regel ook terug, dan kan een deel er dubbel
                      af gaan.{" "}
                      <Link href={`/admin/business/hours/${corrected.get(line.id)}`} className="underline">
                        Kijk eerst bij de uren
                      </Link>
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-ink-500">Bij uren gaan de toeslagen en correcties van die uren altijd mee. Bedragen zonder btw.</p>
          </fieldset>
          <div>
            <Checkbox name="billAgain" label="Dit werk daarna opnieuw factureren" />
            <p className="mt-1 text-[11px] text-ink-500">
              Zodra de creditfactuur vaststaat, komen deze uren, kosten en correcties weer bij Te factureren. Tot dan niet.
              Een regel die je zelf op de factuur typte, zet je zelf op de nieuwe. Zonder vinkje wordt dit werk niet
              meer in rekening gebracht.
            </p>
          </div>
          <FormField label="Waarom?" htmlFor="creditReason" hint="Alleen voor kantoor, de klant ziet dit niet.">
            <Input id="creditReason" name="reason" required maxLength={500} />
          </FormField>
          <button type="submit" className={btnClass}>Maak creditfactuur</button>
        </AnswerForm>
      </details>
    </section>
  );
}
