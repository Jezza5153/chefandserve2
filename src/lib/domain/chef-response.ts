/**
 * What a chef does with their own placement: accept or decline an offer, or cancel after
 * saying yes. The chef is always looked up through the logged-in user, never through an id
 * from the form.
 */
import { and, eq, gte } from "drizzle-orm";

import { ShiftCancelledByChefAdminEmail } from "@/emails/ShiftCancelledByChefAdminEmail";
import { ShiftCancelledByChefClientEmail } from "@/emails/ShiftCancelledByChefClientEmail";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { cancelReasonLabel } from "@/lib/cancellation-severity";
import { diffSeconds, recordChefEvent } from "@/lib/chef-events";
import { db } from "@/lib/db/client";
import { chefs, clients, notifications, placements, roles, shifts, userRoles, users } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { addPlacementComment } from "@/lib/domain/comments";
import { checkPlacement, lockForPlacement } from "@/lib/domain/placement-guard";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";
import { formatDutchDateTime, formatDutchTime } from "@/lib/dutch-time";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import {
  createNotification,
  enqueueIntegrationEvent,
  notifyUser,
  recordEmailMessage,
} from "@/lib/integrations";
import { formatShiftRole } from "@/lib/labels";
import { recipientsFor, tellOffice } from "@/lib/notifications";
import { computeEffectivePermissionSet } from "@/lib/permissions";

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
  | { ok: false; error: "not-found" | "stale" | "past" | "expired" | "overlap" | "full" | "working-time" };

/**
 * Only an answer to an open offer counts. Saying no is always possible, saying yes is checked:
 * another shift at that time, a full shift and the hard limits of the working time law refuse
 * it. Anything else was known to the office when it sent the offer.
 */
export async function answerOffer(args: {
  chefUserId: string;
  placementId: string;
  answer: "accepted" | "rejected";
  /** One-tap reason and own words, for a no. */
  declineReason?: string | null;
  explanation?: string;
}): Promise<OfferResult> {
  const own = await ownPlacement(args.chefUserId, args.placementId);
  if (!own) return { ok: false, error: "not-found" };
  const { placement, chef, shift } = own;
  const now = new Date();
  const declineReason = args.answer === "rejected" ? args.declineReason || null : null;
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
      .select({ status: placements.status, expiresAt: placements.expiresAt })
      .from(placements)
      .where(eq(placements.id, placement.id));
    if (current?.status !== "proposed") return "stale";
    if (args.answer === "accepted") {
      if (shift.startsAt <= now) return "past";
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
        ...(declineReason ? { declineReason } : {}),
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
    body: `${formatShiftRole(shift.roleNeeded)} bij ${client.companyName}, ${whenOf(shift)}. ${chef.fullName} ${why}. Het voorstel staat nog open.`,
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
  const shiftStatus = await withTx(async (tx) => {
    await lockForPlacement(tx, { chefId: chef.id, shiftId: shift.id });
    const cancelled = await tx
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
    if (cancelled.length === 0) return null;
    await recordAuditCore(audit, tx);
    return recomputeShiftStatus(shift.id, tx);
  });
  if (!shiftStatus) return { ok: false, error: "stale" };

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

  const news: CancelNews = {
    ...own,
    when: whenOf(shift),
    hoursUntil: (shift.startsAt.getTime() - now.getTime()) / 3_600_000,
    reason,
    isOpen: shiftStatus === "open",
  };
  // The client first: the mail to the office says whether the client knows.
  const clientMailed = await tellClient(news).catch((e) => {
    console.error("[chef-cancel] client not told:", e);
    return false;
  });
  await mailOffice(news, clientMailed).catch((e) => console.error("[chef-cancel] office not mailed:", e));
  await alertPlanners(news).catch((e) => console.error("[chef-cancel] planners not alerted:", e));
  return { ok: true };
}

type CancelNews = OwnPlacement & {
  when: string;
  hoursUntil: number;
  reason: string;
  /** False when enough other chefs are confirmed. */
  isOpen: boolean;
};

function whenOf(shift: { startsAt: Date; endsAt: Date }): string {
  const start = formatDutchDateTime(shift.startsAt, { weekday: "long", day: "numeric", month: "long" });
  return `${start}–${formatDutchTime(shift.endsAt)}`;
}

/** Everyone in the office who may plan. */
async function planners(): Promise<string[]> {
  const rows = await db
    .select({ id: users.id, role: roles.key })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(users.kind, "internal"), eq(users.status, "active")));
  const roleKeys = new Map<string, string[]>();
  for (const r of rows) roleKeys.set(r.id, [...(roleKeys.get(r.id) ?? []), r.role]);
  const ids: string[] = [];
  for (const [id, keys] of roleKeys) {
    if ((await computeEffectivePermissionSet(id, keys)).has("shifts.write")) ids.push(id);
  }
  return ids;
}

function untilStart(n: CancelNews): string {
  const hours = Math.round(n.hoursUntil);
  if (n.hoursUntil <= 0) return "De dienst is al begonnen.";
  return hours < 1 ? "De dienst begint binnen een uur." : `Nog ${hours} uur tot de start.`;
}

async function alertPlanners(n: CancelNews): Promise<void> {
  const { placement, chef, shift, client, when } = n;
  for (const userId of await planners()) {
    // No reason here: a push is readable on a locked phone.
    await notifyUser({
      userId,
      type: "shift_cancelled_by_chef",
      title: `${chef.fullName} annuleert bij ${client.companyName}`,
      body: `${when}. ${untilStart(n)} ${n.isOpen ? "De dienst staat open: zoek een vervanger." : ""}`.trim(),
      actionUrl: `/admin/business/shifts/${shift.id}`,
      entityType: "placement",
      entityId: placement.id,
      push: true,
    });
  }
}

async function mailOffice(n: CancelNews, clientMailed: boolean): Promise<void> {
  const { placement, chef, shift, client, when } = n;
  const to = await recipientsFor("chef_submission_received");
  if (to.length === 0) return;
  const send = await sendEmail({
    to,
    subject: `${n.hoursUntil < 24 ? "SPOED: " : ""}${chef.fullName} annuleert bij ${client.companyName} (${when})`,
    react: ShiftCancelledByChefAdminEmail({
      chefName: chef.fullName,
      clientName: client.companyName,
      shiftWhen: when,
      shiftRole: formatShiftRole(shift.roleNeeded),
      untilStart: untilStart(n),
      reason: n.reason,
      isOpen: n.isOpen,
      clientMailed,
      shiftUrl: `${env.NEXT_PUBLIC_APP_URL}/admin/business/shifts/${shift.id}`,
    }),
  });
  if (!send.ok) return;
  for (const toEmail of to) {
    await recordEmailMessage({
      providerMessageId: send.id,
      toEmail,
      template: "ShiftCancelledByChefAdminEmail",
      eventKey: "placement_chef_cancelled",
      entityType: "placement",
      entityId: placement.id,
    });
  }
}

/** True when the client got the mail. */
async function tellClient(n: CancelNews): Promise<boolean> {
  const { placement, chef, shift, client, when } = n;
  if (client.userId) {
    await createNotification({
      userId: client.userId,
      type: "shift_cancelled_by_chef",
      title: `${chef.fullName} is verhinderd`,
      body: `Dienst op ${when}. Chef & Serve zoekt vervanging.`,
      actionUrl: `/client/shifts/${shift.id}`,
      entityType: "placement",
      entityId: placement.id,
    });
  }
  // "generic": a client cannot switch this one off.
  const to = await recipientsForClient(client.id, "generic");
  if (to.length === 0) return false;
  const send = await sendEmail({
    to,
    subject: `Chef verhinderd: ${when}`,
    react: ShiftCancelledByChefClientEmail({
      clientContactName: client.contactName,
      companyName: client.companyName,
      chefName: chef.fullName,
      shiftWhen: when,
      hoursUntilShift: n.hoursUntil,
      hubUrl: `${env.NEXT_PUBLIC_APP_URL}/client/shifts/${shift.id}`,
    }),
  });
  if (!send.ok) return false;
  for (const toEmail of to) {
    await recordEmailMessage({
      providerMessageId: send.id,
      toEmail,
      template: "ShiftCancelledByChefClientEmail",
      eventKey: "placement_chef_cancelled",
      entityType: "placement",
      entityId: placement.id,
      userId: client.userId ?? undefined,
    });
  }
  return true;
}
