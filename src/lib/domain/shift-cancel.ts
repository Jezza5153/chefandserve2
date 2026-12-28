/**
 * Cancel a whole shift: the button of the office (`cancelShift`), and an approved request of the
 * client (`cancelShiftIn`, inside the transaction of the decision). Both take the same chefs off
 * and tell the same chefs, and both refuse when somebody has worked: those hours would be lost.
 *
 * Money: this writes no fee and no pay. `cancelled_at` and the planned times stay on the shift.
 */
import { and, asc, eq, ne, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { placements, shiftHours, shifts } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { tellShiftNews, type ShiftNewsReport } from "@/lib/domain/shift-news";
import { cancelShiftAndPlacements } from "@/lib/domain/shift-status";

export type CancelShiftRefusal = "not-found" | "already-cancelled" | "completed" | "has-hours";

/** The chefs who were asked or had said yes, with the status they had: the ones to tell. */
type OnShift = { id: string; was: string }[];

/**
 * The part inside the transaction. One change of a shift at a time, so of two people who cancel
 * together the second one is refused and nobody hears it twice.
 */
export async function cancelShiftIn(
  tx: TxConn,
  args: { shiftId: string; reason: string | null; audit: Awaited<ReturnType<typeof stampFromRequest>> },
): Promise<{ ok: true; onShift: OnShift } | { ok: false; error: CancelShiftRefusal }> {
  const { shiftId, reason, audit } = args;
  const [shift] = await tx.select({ status: shifts.status }).from(shifts).where(eq(shifts.id, shiftId)).for("update");
  if (!shift) return { ok: false, error: "not-found" };
  if (shift.status === "cancelled") return { ok: false, error: "already-cancelled" };
  if (shift.status === "completed") return { ok: false, error: "completed" };
  // Locked as well: a chef can be marked as done without the lock on the shift.
  const chefs = await tx
    .select({ id: placements.id, was: placements.status })
    .from(placements)
    .where(eq(placements.shiftId, shiftId))
    .orderBy(asc(placements.id))
    .for("update");
  const hours = await tx
    .select({ placementId: shiftHours.placementId, status: shiftHours.status })
    .from(shiftHours)
    .where(eq(shiftHours.shiftId, shiftId));
  const voided = new Set(hours.filter((h) => h.status === "void").map((h) => h.placementId));
  // The row with the hours comes just after a chef is marked as done, so that counts by itself.
  if (hours.length > voided.size || chefs.some((p) => p.was === "completed" && !voided.has(p.id))) {
    return { ok: false, error: "has-hours" };
  }

  await cancelShiftAndPlacements(shiftId, reason, tx);
  await recordAuditCore(audit, tx);
  return { ok: true, onShift: chefs.filter((p) => ["proposed", "accepted", "confirmed"].includes(p.was)) };
}

/** A shift that has begun can still be cancelled here: the office knows whether somebody is there. */
export async function cancelShift(args: {
  shiftId: string;
  /** Read by the chefs who had said yes, not by the client. */
  reason: string | null;
  actorUserId: string;
}): Promise<{ ok: true; news: ShiftNewsReport } | { ok: false; error: CancelShiftRefusal }> {
  const { shiftId, actorUserId } = args;
  const reason = args.reason?.trim() || null;
  const audit = await stampFromRequest({
    userId: actorUserId,
    action: "shifts.cancelled",
    resource: "shifts",
    resourceId: shiftId,
    after: { reason },
  });
  const done = await withTx((tx) => cancelShiftIn(tx, { shiftId, reason, audit }));
  if (!done.ok) return done;
  return { ok: true, news: await tellShiftNews("shift_cancelled", { shiftId, placements: done.onShift, reason }) };
}

/**
 * Takes a new shift back that was a mistake. Nobody hears it, so only when no chef was ever asked for it
 * and nobody changed it since. A concept on it goes along.
 */
export async function takeShiftBack({ shiftId, actorUserId }: { shiftId: string; actorUserId: string }): Promise<boolean> {
  const audit = await stampFromRequest({
    userId: actorUserId,
    action: "shifts.cancelled",
    resource: "shifts",
    resourceId: shiftId,
    after: { reason: null, takenBack: true },
  });
  return withTx(async (tx) => {
    const [shift] = await tx
      .select({ status: shifts.status, asMade: sql<boolean>`${shifts.updatedAt} = ${shifts.createdAt}` })
      .from(shifts)
      .where(eq(shifts.id, shiftId))
      .for("update");
    if (shift?.status !== "open" || !shift.asMade) return false;
    const asked = await tx
      .select({ id: placements.id })
      .from(placements)
      .where(and(eq(placements.shiftId, shiftId), ne(placements.status, "draft")))
      .limit(1);
    if (asked.length > 0) return false;
    return (await cancelShiftIn(tx, { shiftId, reason: null, audit })).ok;
  });
}
