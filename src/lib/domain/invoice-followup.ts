/**
 * What holds back the reminders of a sent invoice: a client who does not agree with it, or a promise to
 * pay later. The invoice stays sent and stays open; both only say something about chasing it. The
 * reminders look here again right before one leaves (`invoice-reminders.ts`).
 *
 * The client sees nothing of this: it is a note of the office.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { invoices } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { isOutstanding } from "@/lib/domain/invoice-balance";
import { amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";

type Change = { set: Partial<typeof invoices.$inferInsert>; where: ReturnType<typeof and>; action: string; after: Record<string, unknown> };

/** One change of one invoice with its line in the log, or false when it is no longer like that. */
async function change(invoiceId: string, actorUserId: string, { set, where, action, after }: Change): Promise<boolean> {
  const stamp = await stampFromRequest({ userId: actorUserId, action, resource: "invoices", resourceId: invoiceId, after });
  return withTx(async (tx) => {
    const changed = await tx
      .update(invoices)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(invoices.id, invoiceId), where))
      .returning({ id: invoices.id });
    if (changed.length === 0) return false;
    await recordAuditCore(stamp, tx);
    return true;
  });
}

export type FollowUpResult = { ok: true } | { ok: false; error: "no_text" | "wrong_day" | "not_open" };

/** The client does not agree. From now on no reminder goes out, until `closeDispute`. */
export async function openDispute(args: { invoiceId: string; reason: string; actorUserId: string }): Promise<FollowUpResult> {
  const reason = args.reason.trim();
  if (!reason) return { ok: false, error: "no_text" };
  const done = await change(args.invoiceId, args.actorUserId, {
    set: { disputedAt: new Date(), disputedBy: args.actorUserId, disputeReason: reason },
    where: and(isOutstanding, isNull(invoices.disputedAt)),
    action: "invoices.dispute_opened",
    after: { reason },
  });
  return done ? { ok: true } : { ok: false, error: "not_open" };
}

/** What came of it is in the log. The reminders go on where they were. */
export async function closeDispute(args: { invoiceId: string; outcome: string; actorUserId: string }): Promise<FollowUpResult> {
  const outcome = args.outcome.trim();
  if (!outcome) return { ok: false, error: "no_text" };
  const done = await change(args.invoiceId, args.actorUserId, {
    set: { disputedAt: null, disputedBy: null, disputeReason: null },
    where: isNotNull(invoices.disputedAt),
    action: "invoices.dispute_closed",
    after: { outcome },
  });
  return done ? { ok: true } : { ok: false, error: "not_open" };
}

/** No reminder up to and including this day ("2026-11-06"). Null: they may go again. */
export async function pauseReminders(args: { invoiceId: string; until: string | null; actorUserId: string }): Promise<FollowUpResult> {
  const { invoiceId, until, actorUserId } = args;
  if (until !== null && (!parseDutchDateTime(until, "12:00") || until < amsterdamDayKey(new Date()))) {
    return { ok: false, error: "wrong_day" };
  }
  const done = await change(invoiceId, actorUserId, {
    set: { remindersPausedUntil: until },
    where: until === null ? isNotNull(invoices.remindersPausedUntil) : isOutstanding,
    action: until === null ? "invoices.reminders_resumed" : "invoices.reminders_paused",
    after: { until },
  });
  return done ? { ok: true } : { ok: false, error: "not_open" };
}
