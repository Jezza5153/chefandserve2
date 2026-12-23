/** Putting back what the assistant did with invoices and payments. */
import { and, eq, isNull } from "drizzle-orm";

import { type AnyUndoKind, undoKind } from "@/lib/ai/runtime/undo/kind";
import { db } from "@/lib/db/client";
import { invoiceLines, invoicePayments, invoices, type UndoStep } from "@/lib/db/schema";
import { closeDispute, pauseReminders } from "@/lib/domain/invoice-followup";
import { deleteInvoiceLine, isOpenDraft } from "@/lib/domain/invoice-lines";
import { reversePayment } from "@/lib/domain/invoice-payments";
import { voidInvoice } from "@/lib/domain/invoicing";
import { amsterdamDayKey } from "@/lib/dutch-time";

const RIGHT = { resource: "invoices", action: "write" } as const;

export const invoiceMadeStep = (invoiceId: string, totalCents: number, client: string): UndoStep => ({
  kind: "invoice_made",
  data: { invoiceId, totalCents },
  label: `het concept voor ${client}`,
});

export const lineAddedStep = (lineId: string, label: string): UndoStep => ({ kind: "invoice_line_added", data: { lineId }, label });
export const paymentAddedStep = (paymentId: string, label: string): UndoStep => ({ kind: "payment_added", data: { paymentId }, label });
export const invoiceDisputedStep = (invoiceId: string, label: string): UndoStep => ({ kind: "invoice_disputed", data: { invoiceId }, label });
type Pause = { invoiceId: string; was: string | null; now: string | null };
export const remindersPausedStep = (data: Pause, label: string): UndoStep => ({ kind: "reminders_paused", data, label });

export const moneyUndo: Record<string, AnyUndoKind> = {
  // Still a concept, with nothing put on it or taken off.
  invoice_made: undoKind<{ invoiceId: string; totalCents: number }>({
    right: RIGHT,
    together: (n) => `${n} conceptfacturen`,
    still: async ({ invoiceId, totalCents }) => (await db.$count(invoices, and(eq(invoices.id, invoiceId), isOpenDraft, eq(invoices.totalCents, totalCents)))) === 1,
    back: async ({ invoiceId, totalCents }, userId) => (await voidInvoice({ invoiceId, actorUserId: userId, seenTotalCents: totalCents, reason: "Ongedaan gemaakt" })).ok,
  }),
  // The functions behind these look themselves whether it is still so.
  invoice_line_added: undoKind<{ lineId: string }>({
    right: RIGHT,
    still: async ({ lineId }) =>
      (await db.select({ id: invoiceLines.id }).from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId)).where(and(eq(invoiceLines.id, lineId), isOpenDraft))).length === 1,
    back: async ({ lineId }, userId) => (await deleteInvoiceLine({ lineId, userId })).ok,
  }),
  // The payment stays on the page, as taken back.
  payment_added: undoKind<{ paymentId: string }>({
    right: RIGHT,
    still: async ({ paymentId }) => (await db.$count(invoicePayments, and(eq(invoicePayments.id, paymentId), isNull(invoicePayments.reversedAt)))) === 1,
    back: async ({ paymentId }, userId) => (await reversePayment({ paymentId, actorUserId: userId })).ok,
  }),
  invoice_disputed: undoKind<{ invoiceId: string }>({
    right: RIGHT,
    still: async ({ invoiceId }, userId) => (await db.$count(invoices, and(eq(invoices.id, invoiceId), eq(invoices.disputedBy, userId)))) === 1,
    back: async ({ invoiceId }, userId) => (await closeDispute({ invoiceId, outcome: "Ongedaan gemaakt", actorUserId: userId })).ok,
  }),
  reminders_paused: undoKind<Pause>({
    right: RIGHT,
    still: async ({ invoiceId, now }) =>
      (await db.$count(invoices, and(eq(invoices.id, invoiceId), now === null ? isNull(invoices.remindersPausedUntil) : eq(invoices.remindersPausedUntil, now)))) === 1,
    // A pause that is over by now is none.
    back: async ({ invoiceId, was }, userId) =>
      (await pauseReminders({ invoiceId, until: was && was >= amsterdamDayKey(new Date()) ? was : null, actorUserId: userId })).ok,
  }),
};
