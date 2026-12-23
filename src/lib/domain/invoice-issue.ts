/**
 * Issuing an invoice, and sending it after that. Two separate steps.
 *
 * Issuing makes the invoice final: it gets its number, its dates, our details and those of the
 * client, all in one transaction. From then on nothing on it changes, whatever happens to the
 * company details, the client or the hours. A number is only used by an invoice that is issued, so
 * the series has no holes.
 *
 * Sending mails what was issued. When the mail does not leave, the invoice stays as it is, and the
 * next try sends the same one.
 *
 * A credit invoice goes the same way, with a number in the same series. Issuing it is also what frees
 * the work it takes back, when that may be billed again.
 */
import { createHash } from "node:crypto";

import { render } from "@react-email/components";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";

import { InvoiceKlantEmail } from "@/emails/InvoiceKlantEmail";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { getCompanyDetails, missingCompanyDetails, sellerFrom, type CompanyDetails } from "@/lib/company-details";
import { db } from "@/lib/db/client";
import { clients, invoices } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { freeCreditedWork } from "@/lib/domain/invoice-credit";
import { listInvoiceLines, recomputeInvoiceTotals, type FactuurRegel } from "@/lib/domain/invoice-lines";
import { settle } from "@/lib/domain/invoice-payments";
import { addDaysToKey, amsterdamDayKey, formatDutchDay } from "@/lib/dutch-time";
import { sendEmail, type SendEmailResult } from "@/lib/email";
import { recordEmailMessage } from "@/lib/integrations/email";
import { createNotification } from "@/lib/integrations/notifications";
import { isDraftNumber } from "@/lib/invoice-labels";
import { invoiceTotals } from "@/lib/invoice-totals";
import { invoiceView, type InvoiceView } from "@/lib/invoice-view";

type Conn = typeof db | TxConn;
export type Invoice = typeof invoices.$inferSelect;

/** Something an invoice needs and does not have, and where a person fills it in. */
export type MissingDetail = { what: string; where: "company" | "client" | "invoice" };

/** Payment days when the client has none of its own. */
const DEFAULT_TERM_DAYS = 14;

const missingOfCompany = (company: CompanyDetails): MissingDetail[] =>
  missingCompanyDetails(company).map((what) => ({ what, where: "company" }));

/**
 * What an invoice that went out before our details were kept on it needs to go once more. Nothing
 * for one that has them.
 */
export async function missingToSendAgain(invoice: Pick<Invoice, "seller">): Promise<MissingDetail[]> {
  return invoice.seller ? [] : missingOfCompany(await getCompanyDetails());
}

/** The client as it stands on an invoice that is issued now. */
export type BillTo = Pick<Invoice, "billToName" | "billToEmail" | "billToAddress" | "billToKvk" | "billToBtw">;

const filled = (text: string | null | undefined) => text?.trim() || null;

/**
 * The invoice address of the client, or else its own address with the city. Nothing when the city is
 * not known: an address without one is not complete, and this one is final.
 */
function addressOf(client: Pick<typeof clients.$inferSelect, "billingAddress" | "address" | "city">): string | null {
  const [billing, address, city] = [filled(client.billingAddress), filled(client.address), filled(client.city)];
  if (billing || !address || !city) return billing;
  // Some have the city in the address too. Look behind the house number: before it, it is a street
  // that is named after a city.
  const behindNumber = address.slice(address.search(/\s\d/));
  return behindNumber.toLowerCase().includes(city.toLowerCase()) ? address : `${address}, ${city}`;
}

/**
 * What the law asks of an invoice and what a client needs to pay it, as far as it is not there yet.
 * Pure.
 */
export function missingInvoiceDetails(of: {
  company: CompanyDetails;
  billTo: BillTo;
  lines: Pick<FactuurRegel, "description" | "amountCents" | "vatRateBps" | "vatNote">[];
  isCredit: boolean;
}): MissingDetail[] {
  const { company, billTo, lines, isCredit } = of;
  const missing = missingOfCompany(company);
  const need = (there: unknown, where: MissingDetail["where"], what: string) => {
    if (!there) missing.push({ what, where });
  };
  need(filled(billTo.billToName), "client", "Naam");
  need(billTo.billToAddress, "client", "Adres en stad");
  need(billTo.billToBtw || !lines.some((l) => l.vatNote === "reverse_charged"), "client", "Btw-nummer, omdat er btw wordt verlegd");
  need(lines.length > 0, "invoice", "Een regel: er staat nog niets op deze factuur");
  need(lines.every((l) => filled(l.description)), "invoice", "Een omschrijving bij elke regel");
  // The lines of a credit invoice are those of the first one, also when that one gave no reason.
  need(
    isCredit || lines.every((l) => l.vatRateBps !== 0 || l.vatNote),
    "invoice",
    "De reden van 0% btw. Verwijder die regel en voeg hem opnieuw toe met verlegd of vrijgesteld",
  );
  need(isCredit || invoiceTotals(lines).totalCents >= 0, "invoice", "Een totaal dat niet onder nul ligt: de korting is nu hoger dan de rest");
  return missing;
}

/** The client as it would stand on an invoice of today, and in how many days it pays. */
export async function billToOf(clientId: string, conn: Conn = db): Promise<{ billTo: BillTo; termDays: number }> {
  const [client] = await conn
    .select({
      companyName: clients.companyName,
      billingEmail: clients.billingEmail,
      email: clients.email,
      billingAddress: clients.billingAddress,
      address: clients.address,
      city: clients.city,
      kvk: clients.kvk,
      btw: clients.btw,
      paymentTermsDays: clients.paymentTermsDays,
    })
    .from(clients)
    .where(eq(clients.id, clientId));
  return {
    billTo: {
      billToName: client!.companyName.trim(),
      billToEmail: filled(client!.billingEmail) ?? filled(client!.email),
      billToAddress: addressOf(client!),
      billToKvk: filled(client!.kvk),
      billToBtw: filled(client!.btw),
    },
    termDays: client!.paymentTermsDays ?? DEFAULT_TERM_DAYS,
  };
}

/** What goes on this draft when somebody issues it now, and what is still missing for that. */
export async function detailsForIssue(invoice: Pick<Invoice, "id" | "clientId" | "creditsInvoiceId">, conn: Conn = db) {
  const { billTo, termDays } = await billToOf(invoice.clientId, conn);
  const company = await getCompanyDetails(conn);
  const lines = await listInvoiceLines(invoice.id, conn);
  return {
    billTo,
    company,
    termDays,
    lines,
    missing: missingInvoiceDetails({ company, billTo, lines, isCredit: Boolean(invoice.creditsInvoiceId) }),
  };
}

/**
 * What stands on this invoice, for the page, the PDF and the mail. An open draft shows our details
 * and those of the client as they are now, everything else what was fixed on it.
 */
export async function viewOfInvoice(invoice: Invoice): Promise<InvoiceView> {
  if (invoice.status === "draft" && !invoice.issuedAt) {
    const { billTo, company, lines } = await detailsForIssue(invoice);
    return invoiceView({ ...invoice, ...billTo, seller: company.legalName ? sellerFrom(company) : null }, lines, await originalOf(invoice));
  }
  return invoiceView(invoice, await listInvoiceLines(invoice.id), await originalOf(invoice));
}

/** The invoice that a credit invoice takes back. */
export async function originalOf({ creditsInvoiceId }: Pick<Invoice, "creditsInvoiceId">) {
  if (!creditsInvoiceId) return null;
  const [original] = await db
    .select({ id: invoices.id, number: invoices.number, issueDate: invoices.issueDate })
    .from(invoices)
    .where(eq(invoices.id, creditsInvoiceId));
  return original;
}

/**
 * The next number of a year: "2026-0007". Issuing goes one at a time from here until the
 * transaction ends, so nobody else can read the same highest number.
 */
async function nextNumber(year: string, tx: TxConn): Promise<string> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-number:${year}`}, 0))`);
  const [row] = await tx
    .select({ highest: sql<number>`coalesce(max(split_part(${invoices.number}, '-', 2)::int), 0)` })
    .from(invoices)
    .where(sql`${invoices.number} ~ ${`^${year}-[0-9]{1,8}$`}`);
  return `${year}-${String(Number(row!.highest) + 1).padStart(4, "0")}`;
}

export type IssueResult =
  | { ok: true; invoice: Invoice }
  | { ok: false; error: "not_found" }
  | { ok: false; error: "void" }
  /** Another total than `seenTotalCents`. */
  | { ok: false; error: "changed" }
  | { ok: false; error: "missing"; missing: MissingDetail[] };

/**
 * Makes a draft final. An invoice that is final already comes back as it is.
 *
 * `seenTotalCents` is the total on the screen of whoever presses the button. A colleague can have
 * added a line since: then nothing happens, because what is issued cannot be changed any more.
 */
export async function issueInvoice(args: {
  invoiceId: string;
  actorUserId: string;
  seenTotalCents?: number;
}): Promise<IssueResult> {
  const { invoiceId, actorUserId, seenTotalCents } = args;
  const changed = (totalCents: number) => seenTotalCents !== undefined && seenTotalCents !== totalCents;
  const stamp = await stampFromRequest({
    userId: actorUserId,
    action: "invoices.issued",
    resource: "invoices",
    resourceId: invoiceId,
    after: {},
  });
  return withTx<IssueResult>(async (tx) => {
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!invoice) return { ok: false, error: "not_found" };
    if (invoice.status === "void") return { ok: false, error: "void" };
    if (invoice.status !== "draft" || invoice.issuedAt) {
      if (changed(invoice.totalCents)) return { ok: false, error: "changed" };
      return invoice.seller ? { ok: true, invoice } : addSeller(invoice, tx);
    }

    const { billTo, company, termDays, lines, missing } = await detailsForIssue(invoice, tx);
    // What a credit invoice takes back was worked out when it was made, and nobody can change its lines.
    const isCredit = invoice.creditsInvoiceId !== null;
    if (changed(isCredit ? invoice.totalCents : invoiceTotals(lines).totalCents)) return { ok: false, error: "changed" };
    if (missing.length > 0) return { ok: false, error: "missing", missing };

    const now = new Date();
    const issueDay = amsterdamDayKey(now);
    const dueDay = addDaysToKey(issueDay, termDays);
    if (!isCredit) await recomputeInvoiceTotals(invoiceId, tx);
    const [issued] = await tx
      .update(invoices)
      .set({
        ...billTo,
        // A draft from before numbers were given at issue has one already.
        number: isDraftNumber(invoice.number) ? await nextNumber(issueDay.slice(0, 4), tx) : invoice.number,
        seller: sellerFrom(company),
        issueDate: new Date(issueDay),
        dueDate: new Date(dueDay),
        issuedAt: now,
        updatedAt: now,
      })
      .where(eq(invoices.id, invoiceId))
      .returning();
    if (invoice.creditsInvoiceId) {
      if (invoice.creditFreesWork) await freeCreditedWork(invoiceId, tx);
      // From now on less is open on the first one. With what came in, that can be nothing.
      await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.id, invoice.creditsInvoiceId)).for("update");
      await settle(invoice.creditsInvoiceId, tx);
    }
    const { number, totalCents } = issued!;
    await recordAuditCore({ ...stamp, after: { ...(stamp.after as object), number, totalCents, issueDay, dueDay } }, tx);
    return { ok: true, invoice: issued! };
  });
}

/** An invoice that went out before our details were kept on it gets them once. Its amounts and dates stay. */
async function addSeller(invoice: Invoice, tx: TxConn): Promise<IssueResult> {
  const company = await getCompanyDetails(tx);
  const missing = missingOfCompany(company);
  if (missing.length > 0) return { ok: false, error: "missing", missing };
  const [filledIn] = await tx
    .update(invoices)
    .set({ seller: sellerFrom(company), updatedAt: new Date() })
    .where(eq(invoices.id, invoice.id))
    .returning();
  return { ok: true, invoice: filledIn! };
}

/** What can be mailed: an issued draft, or once more what the client already has. */
const SENDABLE: Invoice["status"][] = ["draft", "sent", "credit"];

/** A click that never came back, because the server stopped halfway, holds up the next one this long. */
const claimIsFree = or(isNull(invoices.sendClaimedAt), lt(invoices.sendClaimedAt, sql`now() - interval '2 minutes'`));

export type SendInvoiceResult =
  | { ok: true; recipientCount: number; number: string }
  /**
   * `busy`: another click is sending it now. `already_sent`: sent since the screen was opened.
   * `changed`: the total is not the one on the screen.
   */
  | { ok: false; error: "not_found" | "not_sendable" | "no_recipient" | "busy" | "already_sent" | "changed" }
  | { ok: false; error: "missing"; missing: MissingDetail[] }
  /** The invoice is issued, with this number, but the client does not have it. */
  | { ok: false; error: "email_failed"; number: string };

/**
 * Issues the invoice when that did not happen yet, and mails it to the client.
 *
 * One press is one mail. `seenSentAt` is when the invoice was last sent according to the screen the
 * button was on: a second click that waited for the first one no longer matches, and sends nothing.
 */
export async function sendInvoice(args: {
  invoiceId: string;
  actorUserId: string;
  seenSentAt: Date | null;
  /** See `issueInvoice`. */
  seenTotalCents?: number;
  /** Absolute base URL (e.g. https://app.chefandserve.nl) for the portal CTA. */
  portalBaseUrl?: string;
}): Promise<SendInvoiceResult> {
  const { invoiceId, actorUserId, seenSentAt, seenTotalCents, portalBaseUrl } = args;
  const [found] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
  if (!found) return { ok: false, error: "not_found" };
  if (!SENDABLE.includes(found.status)) return { ok: false, error: "not_sendable" };

  // Before issuing: an invoice nobody can receive should not get a number.
  const recipients = (await recipientsForClient(found.clientId, "invoice_sent")).sort();
  if (recipients.length === 0) return { ok: false, error: "no_recipient" };

  const issued = await issueInvoice({ invoiceId, actorUserId, seenTotalCents });
  if (!issued.ok) return issued.error === "void" ? { ok: false, error: "not_sendable" } : issued;

  const [invoice] = await db
    .update(invoices)
    .set({ sendClaimedAt: sql`now()` })
    .where(
      and(
        eq(invoices.id, invoiceId),
        inArray(invoices.status, SENDABLE),
        claimIsFree,
        sql`date_trunc('milliseconds', ${invoices.sentAt}) is not distinct from ${seenSentAt?.toISOString() ?? null}::timestamptz`,
      ),
    )
    .returning();
  if (!invoice) {
    const [now] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!now || !SENDABLE.includes(now.status)) return { ok: false, error: "not_sendable" };
    return { ok: false, error: now.sentAt?.getTime() === seenSentAt?.getTime() ? "busy" : "already_sent" };
  }

  const about = { template: "InvoiceKlantEmail", eventKey: "invoice_sent", entityType: "invoices", entityId: invoice.id };
  const mail = await mailInvoice(invoice, recipients, about, portalBaseUrl).catch((e: unknown): SendEmailResult => {
    console.error("[invoice] not mailed:", e instanceof Error ? e.message : e);
    return { ok: false, error: "the mail or its PDF could not be made" };
  });
  if (!mail.ok) {
    await db.update(invoices).set({ sendClaimedAt: null }).where(eq(invoices.id, invoice.id));
    return { ok: false, error: "email_failed", number: invoice.number };
  }

  await markSent(invoice.id, actorUserId, { action: "invoices.sent", after: { recipientCount: recipients.length } });
  // Post-commit, best-effort: track each recipient + notify the klant portal user.
  for (const toEmail of recipients) await recordEmailMessage({ ...about, providerMessageId: mail.id, toEmail });
  const [client] = await db.select({ userId: clients.userId }).from(clients).where(eq(clients.id, invoice.clientId));
  if (client?.userId) {
    const original = await originalOf(invoice);
    await createNotification({
      userId: client.userId,
      type: "invoice_sent",
      ...(original
        ? { title: `Creditfactuur ${invoice.number}`, body: `Bij factuur ${original.number}. Je hoeft niets te doen.` }
        : { title: `Nieuwe factuur ${invoice.number}`, body: `Te voldoen vóór ${dayText(invoice.dueDate)}.` }),
      actionUrl: `/client/invoices/${invoice.id}`,
      entityType: "invoices",
      entityId: invoice.id,
    });
  }
  return { ok: true, recipientCount: recipients.length, number: invoice.number };
}

const dayText = (d: Date) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });

/**
 * Mails the issued invoice with its PDF. Everything in it comes from the invoice itself.
 *
 * The mail service sends one mail per key and day. When it gave no answer, nobody knows whether the
 * mail left: the next press makes the same mail with the same key, so the client still gets one.
 * After a mail that did leave, `sentAt` is another one, and sending again really sends.
 */
async function mailInvoice(
  invoice: Invoice,
  recipients: string[],
  about: NonNullable<Parameters<typeof sendEmail>[0]["about"]>,
  portalBaseUrl?: string,
): Promise<SendEmailResult> {
  const view = await viewOfInvoice(invoice);
  const { invoicePdf } = await import("@/lib/domain/invoice-pdf"); // Heavy, and only needed here.
  const pdf = await invoicePdf(invoice.id);
  if (!pdf) throw new Error("no PDF for this invoice");

  const order = invoice.clientReference ? `, ordernummer ${invoice.clientReference}` : "";
  const subject = `${view.heading}${order}${view.isCredit ? "" : ` — te voldoen vóór ${dayText(invoice.dueDate)}`}`;
  const react = InvoiceKlantEmail({
    view,
    ...(portalBaseUrl ? { invoiceUrl: `${portalBaseUrl.replace(/\/$/, "")}/client/invoices/${invoice.id}` } : {}),
  });
  const attachments = [{ filename: pdf.filename, content: Buffer.from(pdf.bytes).toString("base64"), contentType: "application/pdf" }];
  // The same key with another mail is refused for a day, so the key follows from the mail.
  const same = createHash("sha256").update(JSON.stringify([recipients, subject, await render(react), attachments]));
  const idempotencyKey = `invoice-${invoice.id}-${invoice.sentAt?.getTime() ?? "first"}-${same.digest("hex").slice(0, 32)}`;
  return sendEmail({ to: recipients, subject, react, attachments, about, idempotencyKey });
}

/** The client has it now. A draft becomes a sent invoice; what was sent before only gets a new moment. */
async function markSent(
  invoiceId: string,
  actorUserId: string,
  log: { action: string; after?: Record<string, unknown> },
): Promise<void> {
  const stamp = await stampFromRequest({
    userId: actorUserId,
    action: log.action,
    resource: "invoices",
    resourceId: invoiceId,
    after: log.after ?? {},
  });
  await withTx(async (tx) => {
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    const now = new Date();
    await tx
      .update(invoices)
      .set({
        status: invoice!.status === "draft" ? (invoice!.creditsInvoiceId ? "credit" : "sent") : invoice!.status,
        sentAt: now,
        sendClaimedAt: null,
        updatedAt: now,
      })
      .where(eq(invoices.id, invoiceId));
    await recordAuditCore({ ...stamp, after: { ...(stamp.after as object), number: invoice!.number } }, tx);
  });
}

/**
 * The way out when our mail does not get through: somebody sent the invoice from their own mailbox.
 * Only for an invoice that is issued and did not leave. No mail and no bell.
 */
export async function markInvoiceSentByHand(args: { invoiceId: string; actorUserId: string }): Promise<{ ok: boolean }> {
  const { invoiceId, actorUserId } = args;
  // Takes the claim, so it cannot cross a mail that is on its way.
  const claimed = await db
    .update(invoices)
    .set({ sendClaimedAt: sql`now()` })
    .where(and(eq(invoices.id, invoiceId), eq(invoices.status, "draft"), sql`${invoices.issuedAt} is not null`, claimIsFree))
    .returning({ id: invoices.id });
  if (claimed.length === 0) return { ok: false };
  await markSent(invoiceId, actorUserId, { action: "invoices.sent_by_hand" });
  return { ok: true };
}
