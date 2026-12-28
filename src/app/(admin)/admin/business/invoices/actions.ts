"use server";

/**
 * Invoice server actions — the write surface for /admin/business/invoices.
 * Every action gates on requirePermission("invoices", "write") (looking at the pages
 * is invoices.read) + assertImpersonationAllowed() (a "Bekijk als" session may not
 * issue or settle invoices), and resolves the actor from the session.
 * The rules live in @/lib/domain: invoicing (drafts), invoice-issue (sending), invoice-lines,
 * invoice-credit, invoice-payments and invoice-followup (disputes, pausing reminders).
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { env } from "@/lib/env";
import { euroError, parseEuroCents } from "@/lib/euro";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { createCreditInvoice, type CreateCreditResult } from "@/lib/domain/invoice-credit";
import { closeDispute, openDispute, pauseReminders, type FollowUpResult } from "@/lib/domain/invoice-followup";
import { markInvoiceSentByHand, sendInvoice, type SendInvoiceResult } from "@/lib/domain/invoice-issue";
import { addInvoiceLine, BTW_TARIEVEN, deleteInvoiceLine, HANDMATIGE_SOORTEN, setOrderNumber } from "@/lib/domain/invoice-lines";
import { markInvoicePaid, registerPayment, reversePayment, type PaymentRefusal } from "@/lib/domain/invoice-payments";
import { sendReminder } from "@/lib/domain/invoice-reminders";
import { generateInvoiceForPeriod, voidInvoice } from "@/lib/domain/invoicing";
import { requirePermission } from "@/lib/permissions";
import { answerUrl } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

import { INVOICE_ANSWERS, type InvoiceAnswer } from "./answers";

const LIST = "/admin/business/invoices";

/** The person who may do this, on the invoice of the form. */
async function onInvoice(formData: FormData) {
  const session = await requirePermission("invoices", "write");
  await assertImpersonationAllowed();
  const invoiceId = String(formData.get("invoiceId") ?? "");
  if (!invoiceId) redirect(LIST);
  return { invoiceId, actorUserId: session.user.id };
}

/** Back to the invoice, with what the button did. */
function backTo(invoiceId: string, answer: InvoiceAnswer): never {
  revalidatePath(`${LIST}/${invoiceId}`);
  redirect(answerUrl(`${LIST}/${invoiceId}`, INVOICE_ANSWERS, answer));
}

/** Put what is still to bill for a klant and period on a draft: a new one, or the one that is open. */
export async function generateInvoiceAction(formData: FormData): Promise<void> {
  const session = await requirePermission("invoices", "write");
  await assertImpersonationAllowed();
  const back = (answer: InvoiceAnswer) => redirect(answerUrl(LIST, INVOICE_ANSWERS, answer));
  const clientId = String(formData.get("clientId") ?? "");
  const [periodStart, periodEnd] = ["periodStart", "periodEnd"].map((name) => new Date(String(formData.get(name) || NaN))) as [Date, Date];
  if (!clientId || !(periodStart <= periodEnd)) back("missing-fields");

  const res = await generateInvoiceForPeriod({ clientId, periodStart, periodEnd, actorUserId: session.user.id });

  revalidatePath(LIST);
  if (!res.ok) return back(({ below_zero: "below-zero", zero: "zero", client_not_found: "not-made" } as const)[res.error]);
  if (res.status === "empty") return back("empty");
  // created | extended | exists → straight to the invoice.
  backTo(res.invoiceId, res.status);
}

const NOT_SENT = {
  not_found: "not-sendable",
  not_sendable: "not-sendable",
  no_recipient: "no-recipient",
  busy: "busy",
  already_sent: "already-sent",
  changed: "changed",
  missing: "missing",
  email_failed: "mail-failed",
} as const satisfies Record<Extract<SendInvoiceResult, { ok: false }>["error"], InvoiceAnswer>;

/** Issue the invoice when that did not happen yet, and email it to the klant. */
export async function sendInvoiceAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const seen = String(formData.get("sentAt") ?? "");
  const total = String(formData.get("totalCents") ?? "");
  const res = await sendInvoice({
    ...on,
    seenSentAt: seen ? new Date(seen) : null,
    ...(total ? { seenTotalCents: Number(total) } : {}),
    portalBaseUrl: env.NEXT_PUBLIC_APP_URL,
  });
  backTo(on.invoiceId, res.ok ? "sent" : NOT_SENT[res.error]);
}

/** The mail did not get through, and somebody sent the invoice from their own mailbox. */
export async function sentByHandAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const res = await markInvoiceSentByHand(on);
  backTo(on.invoiceId, res.ok ? "sent-by-hand" : "not-by-hand");
}

/* ----- payments -------------------------------------------------------------- */

/** What the person can put right in the form. For the rest the page itself is out of date. */
const NOT_BOOKED: Partial<Record<PaymentRefusal, string>> = {
  no_amount: "Er is niets geboekt: vul een bedrag in dat niet nul is.",
  wrong_day: INVOICE_ANSWERS["payment-day"].text,
  too_much: "Er is niets geboekt: dit is meer dan er openstaat. Klopt het, vink dan aan dat er meer binnenkwam.",
  no_note: "Er is niets geboekt: zet erbij waarom het geld teruggaat naar de klant.",
  too_much_back: "Er is niets geboekt: er kan niet meer terug naar de klant dan er op deze factuur is binnengekomen.",
};
const notBooked = (error: PaymentRefusal): InvoiceAnswer =>
  error === "changed" ? "payment-changed" : error === "wrong_day" ? "payment-day" : "not-paid";

/** Everything that is open came in, on the day of the form. */
export async function markPaidAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const [day, seen] = [formData.get("receivedOn"), formData.get("openCents")];
  const res = await markInvoicePaid({
    ...on,
    ...(day ? { receivedOn: String(day) } : {}),
    ...(seen ? { seenOpenCents: Number(seen) } : {}),
  });
  backTo(on.invoiceId, res.ok ? "paid" : notBooked(res.error));
}

/** A part, more than was open, or money that goes back to the client. */
export async function addPaymentAction(_previous: string | null, formData: FormData): Promise<string> {
  const on = await onInvoice(formData);
  const typed = typedFields(formData);
  const { cents, error } = parseEuroCents(typed.text("amountEur"), { negative: true });
  if (cents === null) return `Bedrag: ${error ? euroError(error) : "vul dit veld in."}`;
  const res = await registerPayment({
    ...on,
    amountCents: cents,
    receivedOn: typed.text("receivedOn"),
    seenOpenCents: Number(typed.text("openCents") || NaN),
    note: typed.text("note"),
    moreIsRight: formData.get("moreIsRight") === "on",
  });
  if (res.ok) backTo(on.invoiceId, res.paid ? "paid" : "payment-added");
  return NOT_BOOKED[res.error] ?? backTo(on.invoiceId, notBooked(res.error));
}

/** Take back a payment that was entered by mistake. */
export async function reversePaymentAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const res = await reversePayment({ ...on, paymentId: String(formData.get("paymentId") ?? "") });
  backTo(on.invoiceId, res.ok ? "payment-reversed" : res.error === "gone" ? "payment-not-reversed" : "payment-paid-back");
}

/* ----- taking back ----------------------------------------------------------- */

const NOT_CREDITED: Record<Extract<CreateCreditResult, { ok: false }>["error"], string> = {
  not_creditable: "Er is niets gemaakt: alleen een factuur die vaststaat kun je crediteren. Een concept annuleer je.",
  no_reason: "Zet erbij waarom je crediteert. Dit is voor kantoor, de klant ziet het niet.",
  no_lines: "Kies welke regels je crediteert.",
  nothing_left: "Er is niets gemaakt: alle regels van deze factuur zijn al gecrediteerd.",
  lines_changed: "Er is niets gemaakt: een van deze regels is intussen al gecrediteerd. Ververs de pagina en kijk wat er nog over is.",
  surcharge_alone: "Een toeslag komt alleen samen met zijn uren op een nieuwe factuur. Kies ook die uren, of laat het werk niet opnieuw factureren.",
};

/** Make the draft of a credit invoice and go there. */
export async function creditAction(_previous: string | null, formData: FormData): Promise<string> {
  const on = await onInvoice(formData);
  const res = await createCreditInvoice({
    ...on,
    lineIds: formData.getAll("lineId").map(String),
    reason: String(formData.get("reason") ?? ""),
    billAgain: formData.get("billAgain") === "on",
  });
  if (!res.ok) return NOT_CREDITED[res.error];
  return backTo(res.invoiceId, res.status === "created" ? "credit-made" : "credit-exists");
}

/* ----- reminders, and holding them back ---------------------------------------- */

/** The next reminder, now. */
export async function sendReminderAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const res = await sendReminder(on);
  backTo(on.invoiceId, res.ok ? "reminder-sent" : res.error === "failed" ? "reminder-failed" : "reminder-not-sent");
}

const NOT_HELD: Record<Extract<FollowUpResult, { ok: false }>["error"], string> = {
  no_text: "Vul dit eerst in.",
  wrong_day: "Kies vandaag of een latere dag.",
  not_open: "Er is niets veranderd: er staat niets meer open op deze factuur, of een collega was je voor. Ververs de pagina.",
};

/** The client does not agree with the invoice. */
export async function openDisputeAction(_previous: string | null, formData: FormData): Promise<string> {
  const on = await onInvoice(formData);
  const res = await openDispute({ ...on, reason: String(formData.get("reason") ?? "") });
  return res.ok ? backTo(on.invoiceId, "dispute-opened") : NOT_HELD[res.error];
}

export async function closeDisputeAction(_previous: string | null, formData: FormData): Promise<string> {
  const on = await onInvoice(formData);
  const res = await closeDispute({ ...on, outcome: String(formData.get("outcome") ?? "") });
  return res.ok ? backTo(on.invoiceId, "dispute-closed") : NOT_HELD[res.error];
}

/** No reminders up to and including a day. Without a day they may go again. */
export async function pauseRemindersAction(_previous: string | null, formData: FormData): Promise<string> {
  const on = await onInvoice(formData);
  const until = formData.get("resume") ? null : String(formData.get("until") ?? "");
  const res = await pauseReminders({ ...on, until });
  return res.ok ? backTo(on.invoiceId, until ? "reminders-paused" : "reminders-resumed") : NOT_HELD[res.error];
}

/** Void a draft (frees its hours to re-bill, or the lines a credit invoice was going to take back). */
export async function voidInvoiceAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const reason = String(formData.get("reason") ?? "").trim();
  const res = await voidInvoice({ ...on, ...(reason ? { reason } : {}) });
  if (!res.ok) backTo(on.invoiceId, "not-voided");
  backTo(on.invoiceId, res.wasCredit ? "credit-voided" : "voided");
}

/**
 * Add a free line to a DRAFT invoice — a no-show fee, travel costs, materials, a fixed
 * fee or a discount: everything that is not a worked hour.
 */
export async function addLineAction(_previous: string | null, formData: FormData): Promise<string> {
  const { invoiceId, actorUserId } = await onInvoice(formData);
  const typed = typedFields(formData);
  const kind = typed.choice("kind", "Soort", HANDMATIGE_SOORTEN, true);
  const description = typed.required("description", "Omschrijving");
  const { cents, error } = parseEuroCents(typed.text("amountEur"), { negative: true });
  if (cents === null) typed.refuse("Bedrag", error ? euroError(error) : "vul dit veld in.");
  const vat = BTW_TARIEVEN.find((rate) => rate.key === typed.text("vat"));
  if (!vat) typed.refuse("Btw", "maak een keuze uit de lijst.");
  const problem = typed.problem();
  if (problem) return problem;

  const res = await addInvoiceLine({
    invoiceId,
    kind: kind!,
    description,
    amountCents: cents!,
    vatRateBps: vat!.bps,
    vatNote: vat!.note,
    userId: actorUserId,
  });
  return res.ok ? backTo(invoiceId, "line-added") : res.error;
}

/** The order number of the client on a DRAFT invoice. */
export async function setOrderNumberAction(_previous: string | null, formData: FormData): Promise<string> {
  const { invoiceId, actorUserId } = await onInvoice(formData);
  const res = await setOrderNumber({ invoiceId, typed: String(formData.get("orderNumber") ?? ""), userId: actorUserId });
  return res.ok ? backTo(invoiceId, "order-number") : res.error;
}

/** Take a line off a DRAFT invoice. Lines that follow from the hours are refused by the domain. */
export async function removeLineAction(_previous: string | null, formData: FormData): Promise<string> {
  const { invoiceId, actorUserId } = await onInvoice(formData);
  const res = await deleteInvoiceLine({ lineId: String(formData.get("lineId") ?? ""), userId: actorUserId });
  if (!res.ok) return res.error;
  return backTo(invoiceId, res.freedCost ? "cost-removed" : "line-removed");
}
