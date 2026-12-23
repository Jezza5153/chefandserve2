/**
 * What a chef does with their own placement: accept or decline an offer, or cancel after
 * saying yes. The chef is always looked up through the logged-in user, never through an id
 * from the form.
 */
import { and, eq, gte } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { cancelReasonLabel } from "@/lib/cancellation-severity";
import { diffSeconds, recordChefEvent } from "@/lib/chef-events";
import { db } from "@/lib/db/client";
import { chefs, clients, notifications, placements, shifts } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { addPlacementComment } from "@/lib/domain/comments";
import { checkPlacement, lockForPlacement } from "@/lib/domain/placement-guard";
import { shortWhen, tellShiftNews } from "@/lib/domain/shift-news";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";
import { nl } from "@/lib/i18n/dictionaries/nl";
import { enqueueIntegrationEvent } from "@/lib/integrations";
import { formatShiftRole } from "@/lib/labels";
import { tellOffice } from "@/lib/notifications";
import { rejectReason } from "@/lib/reject-reasons";

/** The chef's own placement with its shift, or null when it is not theirs. */
async function ownPlacement(chefUserId: string, placementId: string) {
  const [row] = await db
    .select({ placement: placements, chef: chefs, shift: shifts, client: clients })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(and(eq(placements.id, placementId), eq(chefs.userId, chefUserId)))
    .limit(1);
  return row ?? null;
}
type OwnPlacement = NonNullable<Awaited<ReturnType<typeof ownPlacement>>>;

/**
 * Keep the chef's own words for the office, on the placement. As a "system" note: those stay
 * out of the assistant's search index, and a reason is often about health.
 */
async function keepReason(placementId: string, userId: string, body: string): Promise<void> {
  await addPlacementComment({
    placementId,
    authorUserId: userId,
    authorKind: "system",
    visibility: "internal",
    body: body.slice(0, 1000),
  });
}

/* ----- answer to an offer ---------------------------------------------------- */

export type OfferResult =
  | { ok: true }
  | {
      ok: false;
      error: "not-found" | "stale" | "changed" | "past" | "expired" | "overlap" | "full" | "working-time";
    };

/**
 * Only an answer to an open offer counts, and only to the offer as the chef read it: when the shift
 * was changed since then, they have to look again ("changed"). Saying no is always possible, saying
 * yes is checked: another shift at that time, a full shift and the hard limits of the working time
 * law refuse it. Anything else was known to the office when it sent the offer.
 */
export async function answerOffer(args: {
  chefUserId: string;
  placementId: string;
  answer: "accepted" | "rejected";
  /** `placements.proposedAt` as the chef saw it. Without it the answer only counts when the offer never changed. */
  proposedAt?: Date | null;
  /** For a no: a key from REJECT_REASONS (anything else counts as no reason), and own words. */
  declineReason?: string | null;
  explanation?: string;
}): Promise<OfferResult> {
  const own = await ownPlacement(args.chefUserId, args.placementId);
  if (!own) return { ok: false, error: "not-found" };
  const { placement, chef, shift } = own;
  const now = new Date();
  const declineReason = args.answer === "rejected" ? rejectReason(args.declineReason) : null;
  const explanation = args.answer === "rejected" ? (args.explanation ?? "").trim() : "";

  const audit = await stampFromRequest({
    userId: args.chefUserId,
    action: `placements.chef_${args.answer}`,
    resource: "placements",
    resourceId: placement.id,
    after: declineReason ? { declineReason } : null,
  });
  let tooMuchWork = "";
  const refused = await withTx(async (tx): Promise<Exclude<OfferResult, { ok: true }>["error"] | null> => {
    await lockForPlacement(tx, { chefId: chef.id, shiftId: shift.id });
    const [current] = await tx
      .select({
        status: placements.status,
        expiresAt: placements.expiresAt,
        proposedAt: placements.proposedAt,
        changedFrom: placements.changedFrom,
        startsAt: shifts.startsAt,
      })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(eq(placements.id, placement.id));
    if (current?.status !== "proposed") return "stale";
    const readThisOffer = args.proposedAt
      ? args.proposedAt.getTime() === current.proposedAt.getTime()
      : !current.changedFrom;
    if (!readThisOffer) return "changed";
    if (args.answer === "accepted") {
      if (current.startsAt <= now) return "past";
      if (current.expiresAt && current.expiresAt <= now) return "expired";
      const found = (await checkPlacement(tx, shift.id, [chef.id])).get(chef.id) ?? [];
      if (found.some((f) => f.kind === "overlap")) return "overlap";
      if (found.some((f) => f.kind === "full")) return "full";
      const stops = found.filter((f) => f.weight === "stop");
      if (stops.length > 0) {
        tooMuchWork = stops.map((f) => f.label).join("; ");
        return "working-time";
      }
    }
    await tx
      .update(placements)
      .set({
        status: args.answer,
        respondedAt: now,
        updatedAt: now,
        changedFrom: null,
        // Also without a reason: the one of an earlier no does not count for this one.
        ...(args.answer === "rejected" ? { declineReason } : {}),
      })
      .where(and(eq(placements.id, placement.id), eq(placements.status, "proposed")));
    await recordAuditCore(audit, tx);
    return null;
  });
  if (refused === "working-time") {
    // The chef said yes, so nobody should wait for an answer that was given.
    await tellOfficeOfRefusedYes(own, tooMuchWork).catch((e) => console.error("[chef-response] office not told:", e));
  }
  if (refused) return { ok: false, error: refused };

  if (explanation) {
    await keepReason(placement.id, args.chefUserId, `${chef.fullName} wees af. Reden: ${explanation}`);
  }
  // The chosen reason, never the own words: those are often about health.
  await tellShiftNews(args.answer === "accepted" ? "chef_says_yes" : "chef_says_no", {
    shiftId: shift.id,
    placements: [{ id: placement.id, was: "proposed" }],
    reason: declineReason && nl.shiftDetail.decline.reasons[declineReason],
  });
  await recordChefEvent({
    chefId: chef.id,
    eventType: args.answer === "accepted" ? "proposal_accepted" : "proposal_rejected",
    entityType: "placement",
    entityId: placement.id,
    responseSeconds: diffSeconds(placement.proposedAt, now),
    payload: {
      decision: args.answer,
      shiftId: shift.id,
      ...(declineReason ? { declineReason } : {}),
    },
  });
  return { ok: true };
}

/** Once per offer: a chef who gets a no often presses again. */
async function tellOfficeOfRefusedYes({ placement, chef, shift, client }: OwnPlacement, why: string): Promise<void> {
  const type = "offer_refused_working_time";
  const known = await db.$count(
    notifications,
    and(
      eq(notifications.type, type),
      eq(notifications.entityId, placement.id),
      gte(notifications.createdAt, placement.proposedAt),
    ),
  );
  if (known > 0) return;
  await tellOffice("shift_alert", {
    type,
    title: `${chef.fullName} wil werken, maar dat mag niet`,
    body: `${formatShiftRole(shift.roleNeeded)} bij ${client.companyName}, ${shortWhen(shift)}. ${chef.fullName} ${why}. Het voorstel staat nog open.`,
    actionUrl: `/admin/business/shifts/${shift.id}`,
    entityType: "placement",
    entityId: placement.id,
  });
}

/* ----- cancel after saying yes ---------------------------------------------- */

export type ChefCancelResult =
  | { ok: true }
  | { ok: false; error: "not-found" | "reason-required" | "cannot-cancel" | "stale" };

export async function cancelPlacementByChef(args: {
  chefUserId: string;
  placementId: string;
  /** Key from CANCEL_REASONS. */
  cancelReason: string | null;
  explanation: string;
}): Promise<ChefCancelResult> {
  const explanation = args.explanation.trim();
  if (!args.cancelReason || explanation.length < 5) return { ok: false, error: "reason-required" };

  const own = await ownPlacement(args.chefUserId, args.placementId);
  if (!own) return { ok: false, error: "not-found" };
  const { placement, chef, shift } = own;
  if (!["accepted", "confirmed"].includes(placement.status) || shift.endsAt <= new Date()) {
    return { ok: false, error: "cannot-cancel" };
  }

  const now = new Date();
  const audit = await stampFromRequest({
    userId: args.chefUserId,
    action: "placements.chef_cancelled",
    resource: "placements",
    resourceId: placement.id,
    after: { cancelReason: args.cancelReason, fromStatus: placement.status },
  });
  const cancelled = await withTx(async (tx) => {
    await lockForPlacement(tx, { chefId: chef.id, shiftId: shift.id });
    const updated = await tx
      .update(placements)
      .set({ status: "cancelled", cancelledAt: now, cancelReason: args.cancelReason, updatedAt: now })
      .where(
        and(
          eq(placements.id, placement.id),
          eq(placements.chefId, chef.id),
          eq(placements.status, placement.status),
        ),
      )
      .returning({ id: placements.id });
    if (updated.length === 0) return false;
    await recordAuditCore(audit, tx);
    await recomputeShiftStatus(shift.id, tx);
    return true;
  });
  if (!cancelled) return { ok: false, error: "stale" };

  const reason = `${cancelReasonLabel(args.cancelReason)}: ${explanation}`;
  await keepReason(placement.id, args.chefUserId, `${chef.fullName} annuleerde. Reden: ${reason}`);
  await enqueueIntegrationEvent({
    provider: "internal",
    eventType: "placement.cancelled_by_chef",
    entityType: "placement",
    entityId: placement.id,
    payload: { cancelReason: args.cancelReason, chefId: chef.id, shiftId: shift.id },
    // A chef can be asked again for the same shift, and cancel again.
    idempotencyKey: `placement.cancelled_by_chef:${placement.id}:${now.getTime()}`,
  });
  await recordChefEvent({
    chefId: chef.id,
    eventType: "shift_cancelled_by_chef",
    entityType: "placement",
    entityId: placement.id,
    payload: { cancelReason: args.cancelReason, fromStatus: placement.status, shiftId: shift.id },
  });

  await tellShiftNews("chef_cancels", {
    shiftId: shift.id,
    placements: [{ id: placement.id, was: placement.status }],
    reason,
  });
  return { ok: true };
}
