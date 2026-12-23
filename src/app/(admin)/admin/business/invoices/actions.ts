"use server";

/**
 * Invoice server actions — the write surface for /admin/business/invoices.
 * Every action gates on requirePermission("invoices", "write") (looking at the pages
 * is invoices.read) + assertImpersonationAllowed() (a "Bekijk als" session may not
 * issue or settle invoices), and resolves the actor from the session.
 * The rules live in @/lib/domain: invoicing (drafts), invoice-issue (sending), invoice-lines.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { env } from "@/lib/env";
import { euroError, parseEuroCents } from "@/lib/euro";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { markInvoiceSentByHand, sendInvoice, type SendInvoiceResult } from "@/lib/domain/invoice-issue";
import { addInvoiceLine, BTW_TARIEVEN, deleteInvoiceLine, HANDMATIGE_SOORTEN, setOrderNumber } from "@/lib/domain/invoice-lines";
import { generateInvoiceForPeriod, markInvoicePaid, voidInvoice } from "@/lib/domain/invoicing";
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
  if (!res.ok) return back(res.error === "below_zero" ? "below-zero" : "not-made");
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

/** Mark a sent invoice as paid. */
export async function markPaidAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const res = await markInvoicePaid(on);
  backTo(on.invoiceId, res.ok ? "paid" : "not-paid");
}

/** Void a draft (frees its hours to re-bill). */
export async function voidInvoiceAction(formData: FormData): Promise<void> {
  const on = await onInvoice(formData);
  const reason = String(formData.get("reason") ?? "").trim();
  const res = await voidInvoice({ ...on, ...(reason ? { reason } : {}) });
  backTo(on.invoiceId, res.ok ? "voided" : "not-voided");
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
