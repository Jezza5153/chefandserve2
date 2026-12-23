/**
 * CHEF-PR7 — ZZP self-billing domain. A freelance chef invoices Chef & Serve for
 * shifts worked (chef → agency). Distinct from the invoicing chat's klant-billing.
 *
 * Lifecycle: concept → submitted → approved → paid (or rejected). Atomic guarded
 * transitions (UPDATE … WHERE status='<expected>'). Ownership IS the lookup — the
 * caller passes the session-resolved chefId. Owner notified on submit; chef
 * notified on every decision. Amounts are the chef's claim; finance confirms.
 *
 * Approving names the work the invoice pays, see `./chef-invoice-check`. Only a chef who works as
 * zzp, or both ways, sends invoices: who is on the payroll would get the money twice.
 */
import { and, desc, eq, gte, inArray, ne, sql, type SQLWrapper } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { betaalbatches, betaalbatchRegels, chefInvoiceItems, chefInvoices, chefs } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { recordAuditCore, recordAuditFromRequest, stampFromRequest } from "@/lib/audit";
import { holdOpenWork, type SeenWork } from "@/lib/domain/chef-invoice-check";
import { checkInvoice, isReason, vatProblem } from "@/lib/domain/chef-invoice-sums";
import { sendsInvoices } from "@/lib/domain/payroll";
import { createNotification, createNotificationsFanOut } from "@/lib/integrations";
import { officeUserIds } from "@/lib/notifications";

export { sendsInvoices };

export type ChefInvoiceStatus = "concept" | "submitted" | "approved" | "paid" | "rejected";

const clamp = (s: string | null | undefined, n = 500): string | null =>
  (s ?? "").trim().slice(0, n) || null;

export type CreateChefInvoiceInput = {
  chefId: string;
  actorUserId: string;
  amountCents: number;
  periodFrom?: string | null; // YYYY-MM-DD
  periodTo?: string | null;
  reference?: string | null;
  note?: string | null;
  invoiceR2Key?: string | null;
  /** true → status 'submitted' (sent to office); false → 'concept' (saved draft). */
  submit: boolean;
};

/**
 * Save an invoice of a chef, or send it in. The same invoice sent again within a day, from a second
 * tab for instance, is that first invoice: it is stored once and the office hears of it once.
 */
export async function createChefInvoice(
  input: CreateChefInvoiceInput,
): Promise<{ ok: boolean; id?: string; reason?: "bad-amount" | "amount-too-large" | "not-zzp" }> {
  const cents = Math.round(input.amountCents ?? 0);
  if (!Number.isFinite(cents) || cents <= 0) return { ok: false, reason: "bad-amount" };
  if (cents > 5_000_000) return { ok: false, reason: "amount-too-large" }; // €50k sanity cap

  const values = {
    chefId: input.chefId,
    amountCents: cents,
    periodFrom: input.periodFrom ?? null,
    periodTo: input.periodTo ?? null,
    reference: clamp(input.reference, 120),
    note: clamp(input.note),
    invoiceR2Key:
      input.invoiceR2Key && input.invoiceR2Key.startsWith(`chefs/${input.chefId}/invoices/`)
        ? input.invoiceR2Key
        : null,
  };
  const stamp = await stampFromRequest({
    userId: input.actorUserId,
    action: input.submit ? "chef_invoice.submitted" : "chef_invoice.concept_created",
    resource: "chef_invoices",
    after: { chefId: input.chefId, amountCents: cents },
  });
  const saved = await withTx(async (tx) => {
    // Held until the end, so a second tab waits here and then finds the first invoice.
    const [chef] = await tx
      .select({ fullName: chefs.fullName, employmentType: chefs.employmentType })
      .from(chefs)
      .where(eq(chefs.id, input.chefId))
      .for("no key update");
    if (!chef || !sendsInvoices(chef.employmentType)) return null;
    const first = await sentBefore(values, input.submit, tx);
    if (first) return { id: first, isNew: false, chefName: chef.fullName };

    const [row] = await tx
      .insert(chefInvoices)
      .values({
        ...values,
        status: input.submit ? "submitted" : "concept",
        submittedAt: input.submit ? new Date() : null,
      })
      .returning({ id: chefInvoices.id });
    await recordAuditCore({ ...stamp, resourceId: row!.id }, tx);
    return { id: row!.id, isNew: true, chefName: chef.fullName };
  });
  if (!saved) return { ok: false, reason: "not-zzp" };
  if (input.submit && saved.isNew) await tellOffice(saved.id, saved.chefName);
  return { ok: true, id: saved.id };
}

/** How long an invoice that is the same in everything counts as the same invoice. */
const SAME_INVOICE_HOURS = 24;

/** The invoice that was just stored with exactly this on it, or null. One that was rejected may come again. */
async function sentBefore(
  { chefId, amountCents, invoiceR2Key, ...typed }: Pick<
    typeof chefInvoices.$inferInsert,
    "chefId" | "amountCents" | "periodFrom" | "periodTo" | "reference" | "note" | "invoiceR2Key"
  >,
  sent: boolean,
  tx: TxConn,
): Promise<string | null> {
  const same = (column: SQLWrapper, value: string | null | undefined) => sql`${column} is not distinct from ${value ?? null}`;
  const rows = await tx
    .select({ id: chefInvoices.id, invoiceR2Key: chefInvoices.invoiceR2Key })
    .from(chefInvoices)
    .where(
      and(
        eq(chefInvoices.chefId, chefId),
        inArray(chefInvoices.status, sent ? ["submitted", "approved", "paid"] : ["concept"]),
        gte(chefInvoices.createdAt, new Date(Date.now() - SAME_INVOICE_HOURS * 3_600_000)),
        eq(chefInvoices.amountCents, amountCents),
        same(chefInvoices.periodFrom, typed.periodFrom),
        same(chefInvoices.periodTo, typed.periodTo),
        same(chefInvoices.reference, typed.reference),
        same(chefInvoices.note, typed.note),
      ),
    )
    .orderBy(chefInvoices.createdAt, chefInvoices.id);
  // Every upload has a folder of its own, so only the name of the file says whether it is the same.
  const fileName = (key: string | null | undefined) => key?.split("/").at(-1) ?? null;
  return rows.find((row) => fileName(row.invoiceR2Key) === fileName(invoiceR2Key))?.id ?? null;
}

async function tellOffice(invoiceId: string, chefName: string): Promise<void> {
  await createNotificationsFanOut(await officeUserIds("chef_request"), {
    type: "chef_invoice",
    title: `Factuur ontvangen — ${chefName}`,
    // No amount: this also reaches people who may not see invoices.
    body: "Ingediend ter goedkeuring.",
    actionUrl: `/admin/business/chef-invoices/${invoiceId}`,
    entityType: "chef_invoices",
    entityId: invoiceId,
  });
}

/** The own invoices of a chef, with only what the chef may read. The newest first. */
export function listChefInvoices(chefId: string) {
  return db
    .select({
      id: chefInvoices.id,
      status: chefInvoices.status,
      amountCents: chefInvoices.amountCents,
      reference: chefInvoices.reference,
      /** What the office wrote for the chef. `approvalReason` is for the office, and stays there. */
      decisionNote: chefInvoices.decisionNote,
    })
    .from(chefInvoices)
    .where(eq(chefInvoices.chefId, chefId))
    .orderBy(desc(chefInvoices.createdAt), chefInvoices.id);
}

/** Submit a previously-saved concept (atomic: only from 'concept'). */
export async function submitChefInvoice(args: {
  id: string;
  chefId: string;
  actorUserId: string;
}): Promise<{ ok: boolean; reason?: string }> {
  const [chef] = await db
    .select({ fullName: chefs.fullName, employmentType: chefs.employmentType })
    .from(chefs)
    .where(eq(chefs.id, args.chefId));
  if (!chef || !sendsInvoices(chef.employmentType)) return { ok: false, reason: "not-zzp" };
  const updated = await db
    .update(chefInvoices)
    .set({ status: "submitted", submittedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(chefInvoices.id, args.id),
        eq(chefInvoices.chefId, args.chefId), // ownership
        eq(chefInvoices.status, "concept"),
      ),
    )
    .returning({ id: chefInvoices.id });
  if (updated.length === 0) return { ok: false, reason: "not-concept-or-not-owned" };
  await recordAuditFromRequest({
    userId: args.actorUserId,
    action: "chef_invoice.submitted",
    resource: "chef_invoices",
    resourceId: args.id,
  }).catch(() => {});
  await tellOffice(args.id, chef.fullName);
  return { ok: true };
}

/** Why an approval was not saved. */
export type ApprovalRefusal = "wrong-state" | "bad-vat" | "work-changed" | "reason-needed";

export type ChefInvoiceDecision =
  | {
      decision: "approved";
      /** The VAT part of the amount, as a person read it on the invoice. */
      vatCents: number;
      /** The work this invoice pays, with the amounts the office saw. */
      items: SeenWork[];
      /** Why more than expected is right. The chef never reads this. */
      reason?: string | null;
    }
  | { decision: "rejected"; decisionNote?: string | null }
  | { decision: "paid" };

/**
 * Office decision (approve / reject / mark paid). Atomic guarded transitions.
 *
 * Approving writes down which work the invoice pays, so nothing pays that work again. Without VAT
 * the invoice may not be higher than that work, unless somebody writes down why.
 *
 * "Paid" by hand is for money that left outside this system. An invoice in a live payment
 * batch becomes paid when that batch does, or the bank would pay it a second time.
 */
export async function decideChefInvoice(
  args: { id: string; decidedBy: string } & ChefInvoiceDecision,
): Promise<{ ok: true } | { ok: false; reason: ApprovalRefusal | "in-payment-batch" }> {
  const decided = args.decision === "approved" ? await approve(args) : await rejectOrMarkPaid(args);
  if (typeof decided === "string") return { ok: false, reason: decided };
  await tellChef(decided.chefId, args.id, args.decision);
  return { ok: true };
}

async function approve(
  args: { id: string; decidedBy: string } & Extract<ChefInvoiceDecision, { decision: "approved" }>,
): Promise<{ chefId: string } | ApprovalRefusal> {
  const stamp = await stampFromRequest({
    userId: args.decidedBy,
    action: "chef_invoice.approved",
    resource: "chef_invoices",
    resourceId: args.id,
  });
  return withTx(async (tx): Promise<{ chefId: string } | ApprovalRefusal> => {
    // First the invoice, then the work: the same order everywhere.
    const [invoice] = await tx
      .select({ chefId: chefInvoices.chefId, amountCents: chefInvoices.amountCents })
      .from(chefInvoices)
      .where(and(eq(chefInvoices.id, args.id), eq(chefInvoices.status, "submitted")))
      .for("update");
    if (!invoice) return "wrong-state";
    if (vatProblem(invoice.amountCents, args.vatCents)) return "bad-vat";
    const work = await holdOpenWork(invoice.chefId, args.items, tx);
    if (!work) return "work-changed";
    const { expectedCents } = work;
    const { netCents, needsReason } = checkInvoice({ ...invoice, vatCents: args.vatCents, expectedCents });
    if (needsReason && !isReason(args.reason)) return "reason-needed";

    if (work.lines.length > 0) {
      await tx.insert(chefInvoiceItems).values(work.lines.map((line) => ({ ...line, chefInvoiceId: args.id })));
    }
    const now = new Date();
    await tx
      .update(chefInvoices)
      .set({
        status: "approved",
        vatCents: args.vatCents,
        expectedCents,
        approvalReason: clamp(args.reason),
        decidedBy: args.decidedBy,
        decidedAt: now,
        decisionNote: null,
        updatedAt: now,
      })
      .where(eq(chefInvoices.id, args.id));
    await recordAuditCore(
      {
        ...stamp,
        after: {
          ...(stamp.after as object),
          decision: "approved",
          vatCents: args.vatCents,
          netCents,
          expectedCents,
          parts: work.lines.length,
          aboveExpected: needsReason,
        },
      },
      tx,
    );
    return { chefId: invoice.chefId };
  });
}

async function rejectOrMarkPaid(
  args: { id: string; decidedBy: string } & Exclude<ChefInvoiceDecision, { decision: "approved" }>,
): Promise<{ chefId: string } | "wrong-state" | "in-payment-batch"> {
  // reject only from 'submitted'; paid only from 'approved'.
  const from: ChefInvoiceStatus = args.decision === "paid" ? "approved" : "submitted";
  const stamp = await stampFromRequest({
    userId: args.decidedBy,
    action: `chef_invoice.${args.decision}`,
    resource: "chef_invoices",
    resourceId: args.id,
    after: { decision: args.decision },
  });
  return withTx(async (tx): Promise<{ chefId: string } | "wrong-state" | "in-payment-batch"> => {
    // A payment batch holds the invoice too, so after this lock its line is there or never comes.
    const [invoice] = await tx
      .select({ chefId: chefInvoices.chefId, status: chefInvoices.status })
      .from(chefInvoices)
      .where(eq(chefInvoices.id, args.id))
      .for("update");
    if (args.decision === "paid") {
      const inBatch = await tx
        .select({ id: betaalbatches.id })
        .from(betaalbatchRegels)
        .innerJoin(betaalbatches, eq(betaalbatches.id, betaalbatchRegels.batchId))
        .where(and(eq(betaalbatchRegels.chefInvoiceId, args.id), ne(betaalbatches.status, "cancelled")));
      if (inBatch.length > 0) return "in-payment-batch";
    }
    if (invoice?.status !== from) return "wrong-state";

    const now = new Date();
    await tx
      .update(chefInvoices)
      .set({
        status: args.decision,
        decidedBy: args.decidedBy,
        decidedAt: now,
        decisionNote: args.decision === "rejected" ? clamp(args.decisionNote) : undefined,
        paidAt: args.decision === "paid" ? now : undefined,
        updatedAt: now,
      })
      .where(eq(chefInvoices.id, args.id));
    await recordAuditCore(stamp, tx);
    return { chefId: invoice.chefId };
  });
}

/** The chef reads what was decided. Never why the office paid more, and never what the client pays. */
async function tellChef(chefId: string, invoiceId: string, decision: ChefInvoiceDecision["decision"]): Promise<void> {
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, chefId) });
  if (!chef?.userId) return;
  const label = decision === "approved" ? "goedgekeurd" : decision === "paid" ? "betaald" : "afgewezen";
  await createNotification({
    userId: chef.userId,
    type: "chef_invoice_decision",
    title: `Je factuur is ${label}`,
    body:
      decision === "rejected"
        ? "Het kantoor heeft je factuur afgewezen — bekijk de opmerking."
        : `Het kantoor heeft je factuur ${label}.`,
    actionUrl: "/chef/facturen",
    entityType: "chef_invoices",
    entityId: invoiceId,
  }).catch(() => {});
}

/** Admin: invoices awaiting action (submitted + approved-but-unpaid). */
export async function listPendingChefInvoices(): Promise<
  Array<{ id: string; chefId: string; chefName: string; status: string; amountCents: number; periodFrom: string | null; periodTo: string | null; reference: string | null; invoiceR2Key: string | null; submittedAt: Date | null; paymentBatch: string | null }>
> {
  return db
    .select({
      id: chefInvoices.id,
      chefId: chefInvoices.chefId,
      chefName: chefs.fullName,
      status: chefInvoices.status,
      amountCents: chefInvoices.amountCents,
      periodFrom: chefInvoices.periodFrom,
      periodTo: chefInvoices.periodTo,
      reference: chefInvoices.reference,
      invoiceR2Key: chefInvoices.invoiceR2Key,
      submittedAt: chefInvoices.submittedAt,
      paymentBatch: betaalbatches.nummer,
    })
    .from(chefInvoices)
    .innerJoin(chefs, eq(chefs.id, chefInvoices.chefId))
    .leftJoin(betaalbatchRegels, eq(betaalbatchRegels.chefInvoiceId, chefInvoices.id))
    .leftJoin(
      betaalbatches,
      and(eq(betaalbatches.id, betaalbatchRegels.batchId), ne(betaalbatches.status, "cancelled")),
    )
    .where(inArray(chefInvoices.status, ["submitted", "approved"]))
    .orderBy(desc(chefInvoices.submittedAt), chefInvoices.id);
}
