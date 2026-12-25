/**
 * Hours domain helpers — PR-CHEF-1 + PR-CHEF-3. Changing hours that are approved: `hours-corrections.ts`.
 *
 * Centralizes the state-machine writes + email cascade so chef portal,
 * klant portal, admin detail, and admin bulk-approve all share the same
 * trust chain semantics. Every transition still does the same five things:
 *
 *   1. Atomic UPDATE shift_hours WHERE status='<expected>'
 *   2. Insert audit_log row
 *   3. Enqueue integration_outbox event
 *   4. Create in-app notification(s)
 *   5. Send email(s) + recordEmailMessage
 *
 * Auth is the CALLER's responsibility — these helpers do not check roles.
 */

import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { diffMinutes, recordChefEvent } from "@/lib/chef-events";
import { withTx } from "@/lib/db/tx";
import { berekenEnBewaarToeslagen } from "@/lib/domain/surcharges";
import {
  chefs,
  clients,
  shiftHours,
  shifts,
  type ShiftHours,
} from "@/lib/db/schema";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { formatDutchTime } from "@/lib/dutch-time";
import { sendEmail } from "@/lib/email";
import {
  approvalRefusedText,
  chefPaymentStep,
  computeChefAmountCents,
  formatShiftDay,
  formatWorkedMinutes,
  type ApprovalRefusal,
  type HoursStatus,
} from "@/lib/hours-labels";
import {
  createNotification,
  enqueueIntegrationEvent,
  notifyUser,
  recordEmailMessage,
} from "@/lib/integrations";

import { HoursApprovedChefEmail } from "@/emails/HoursApprovedChefEmail";
import { HoursApprovedKlantEmail } from "@/emails/HoursApprovedKlantEmail";
import { HoursRejectedByAdminEmail } from "@/emails/HoursRejectedByAdminEmail";
import { HoursSubmittedKlantEmail } from "@/emails/HoursSubmittedKlantEmail";
import { RatingPendingKlantEmail } from "@/emails/RatingPendingKlantEmail";

type HoursOnShift = Pick<ShiftHours, "startedAt" | "endedAt" | "breakMinutes"> & { shiftStart: Date; shiftEnd: Date };
type HoursToReview = HoursOnShift & Pick<ShiftHours, "chefRateCents" | "clientRateCents" | "chefNotes" | "clientNotes">;

/**
 * Where the hours differ so much from the planning that a person has to look: the start or the end
 * more than half an hour, or a break of more than an hour. In words; empty when it is close enough.
 */
export function deviations(row: HoursOnShift): string[] {
  const apart = (what: string, worked: Date, planned: Date) => {
    const minutes = Math.round((worked.getTime() - planned.getTime()) / 60000);
    if (Math.abs(minutes) <= 30) return [];
    return [`${what} ${Math.abs(minutes)} min ${minutes > 0 ? "later" : "eerder"} dan gepland`];
  };
  return [
    ...apart("begin", row.startedAt, row.shiftStart),
    ...apart("einde", row.endedAt, row.shiftEnd),
    ...(row.breakMinutes > 60 ? [`pauze van ${row.breakMinutes} min`] : []),
  ];
}

/**
 * What a person has to look at before these hours may be approved; null when
 * nothing stands out. Only rows without a remark can be approved from the queue
 * in one click or in bulk, the rest goes through the detail page.
 */
export function hoursRemark(
  row: HoursToReview,
): "no_rate" | "deviates" | "chef_note" | "client_note" | null {
  if (!row.chefRateCents || !row.clientRateCents) return "no_rate";
  if (deviations(row).length > 0) return "deviates";
  if (row.chefNotes?.trim()) return "chef_note";
  if (row.clientNotes?.trim()) return "client_note";
  return null;
}

/**
 * Tell the client that a chef's hours are waiting for a signature: bell and mail.
 * The amount is the client price. What the chef earns never goes to a client.
 */
export async function announceHoursToSign(hoursId: string): Promise<void> {
  const [row] = await db
    .select({
      clientId: shiftHours.clientId,
      shiftId: shiftHours.shiftId,
      startedAt: shiftHours.startedAt,
      endedAt: shiftHours.endedAt,
      breakMinutes: shiftHours.breakMinutes,
      workedMinutes: shiftHours.workedMinutes,
      clientRateCents: shiftHours.clientRateCents,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      clientUserId: clients.userId,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.id, hoursId))
    .limit(1);
  if (!row) return;

  const path = `/client/shifts/${row.shiftId}/hours`;
  if (row.clientUserId) {
    await createNotification({
      userId: row.clientUserId,
      type: "hours_to_sign",
      title: `Uren te ondertekenen — ${row.chefName}`,
      body: `Even controleren en akkoord geven.`,
      actionUrl: path,
      entityType: "shift_hours",
      entityId: hoursId,
    });
  }

  const to = await recipientsForClient(row.clientId, "hours_ready_to_sign");
  if (to.length === 0) return;
  const send = await sendEmail({
    to,
    subject: `Uren te ondertekenen — ${row.chefName} op ${formatShiftDay(row.shiftStart)}`,
    react: HoursSubmittedKlantEmail({
      recipientName: row.clientName,
      chefName: row.chefName,
      shiftDate: row.shiftStart,
      scheduledStart: formatDutchTime(row.shiftStart),
      scheduledEnd: formatDutchTime(row.shiftEnd),
      actualStart: formatDutchTime(row.startedAt),
      actualEnd: formatDutchTime(row.endedAt),
      breakMinutes: row.breakMinutes,
      workedHoursLabel: formatWorkedMinutes(row.workedMinutes),
      amountExVatEur: row.clientRateCents
        ? computeChefAmountCents(row.workedMinutes, row.clientRateCents) / 100
        : null,
      signUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}${path}`,
    }),
  });
  if (!send.ok) return;
  for (const addr of to) {
    await recordEmailMessage({
      providerMessageId: send.id,
      toEmail: addr,
      template: "HoursSubmittedKlantEmail",
      eventKey: "hours_submitted",
      entityType: "shift_hours",
      entityId: hoursId,
      userId: row.clientUserId ?? undefined,
    });
  }
}

export type HoursNotSent = "not-found" | "not-ended" | "bad-times" | "break-too-long" | "stale";

/**
 * Hand in the hours of one shift: the client gets them to sign. The chef comes from the login, so hours
 * of somebody else do not exist here. Only hours that are with the chef can be sent: whatever way they
 * are sent a second time, it is "stale" and nobody hears of it again.
 */
export async function submitHours(args: {
  chefUserId: string;
  placementId: string;
  startedAt: Date;
  endedAt: Date;
  breakMinutes: number;
  notes: string | null;
}): Promise<{ ok: true } | { ok: false; reason: HoursNotSent }> {
  const { placementId, startedAt, endedAt, breakMinutes } = args;
  const [row] = await db
    .select({
      id: shiftHours.id,
      chefId: shiftHours.chefId,
      chefRateCents: shiftHours.chefRateCents,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(and(eq(shiftHours.placementId, placementId), eq(chefs.userId, args.chefUserId)))
    .limit(1);
  if (!row) return { ok: false, reason: "not-found" };

  const now = new Date();
  if (endedAt <= startedAt) return { ok: false, reason: "bad-times" };
  if (row.shiftEnd > now || endedAt > now) return { ok: false, reason: "not-ended" };
  const workedMinutes = Math.floor((endedAt.getTime() - startedAt.getTime()) / 60000) - breakMinutes;
  if (workedMinutes <= 0) return { ok: false, reason: "break-too-long" };

  const audit = await stampFromRequest({
    userId: args.chefUserId,
    action: "shift_hours.submit",
    resource: "shift_hours",
    resourceId: row.id,
    after: { workedMinutes, breakMinutes, chefRateCents: row.chefRateCents, via: "chef-portal" },
  });
  const sent = await withTx(async (tx) => {
    const updated = await tx
      .update(shiftHours)
      .set({
        startedAt,
        endedAt,
        breakMinutes,
        workedMinutes,
        chefNotes: args.notes?.trim() || null,
        status: "submitted",
        submittedAt: now,
        clientRejectedAt: null,
        adminRejectedAt: null,
        updatedAt: now,
      })
      .where(
        and(eq(shiftHours.id, row.id), inArray(shiftHours.status, ["draft", "client_rejected", "admin_rejected"])),
      )
      .returning({ id: shiftHours.id });
    if (updated.length === 0) return false;
    await recordAuditCore(audit, tx);
    return true;
  });
  if (!sent) return { ok: false, reason: "stale" };

  // Hours that came back are sent again: that is an event of its own.
  await enqueueIntegrationEvent({
    provider: "internal",
    eventType: "hours.submitted",
    entityType: "shift_hours",
    entityId: row.id,
    payload: { placementId, workedMinutes, chefRateCents: row.chefRateCents },
    idempotencyKey: `hours.submitted:${row.id}:${now.getTime()}`,
  });
  await announceHoursToSign(row.id);
  await recordChefEvent({
    chefId: row.chefId,
    eventType: "hours_submitted",
    entityType: "shift_hours",
    entityId: row.id,
    delayFromShiftEndMin: diffMinutes(row.shiftEnd, now),
    workedVsScheduledMin: workedMinutes - diffMinutes(row.shiftStart, row.shiftEnd),
    payload: { workedMinutes, breakMinutes, chefRateCents: row.chefRateCents },
  });
  return { ok: true };
}

/** Not signed by the client, and not final either. */
export const UNSIGNED: readonly HoursStatus[] = ["draft", "submitted", "client_rejected", "admin_rejected"];

/**
 * Approve a single shift_hours row. Atomic. Idempotent on outbox.
 * Every approve button uses this, so every approval has the same checks and mails.
 * Throws, with nothing approved, when the audit row or a surcharge cannot be stored.
 */
export async function approveHoursRow(args: {
  hoursId: string;
  approverUserId: string;
  /**
   * Why the hours are approved although the client did not sign. Without it only signed hours can be
   * approved. The rest goes the same. It is kept with the hours, unless the client did sign.
   */
  unsignedReason?: string;
}): Promise<{ ok: true } | { ok: false; reason: "no_rate" | "no_reason" | "stale" }> {
  const unsignedReason = args.unsignedReason?.trim();
  if (unsignedReason !== undefined && unsignedReason.length < 5) return { ok: false, reason: "no_reason" };
  const allowedFrom: HoursStatus[] = ["client_signed", ...(unsignedReason ? UNSIGNED : [])];

  // K3 money guard: approving a row with a missing/zero chef OR client rate would book
  // €0 to payroll + invoicing — refuse it (the rate must be fixed first). The office can
  // correct rates at any moment, so the atomic transition below checks them once more.
  const [rateRow] = await db
    .select({
      chefRateCents: shiftHours.chefRateCents,
      clientRateCents: shiftHours.clientRateCents,
    })
    .from(shiftHours)
    .where(eq(shiftHours.id, args.hoursId))
    .limit(1);
  if (rateRow && (!rateRow.chefRateCents || !rateRow.clientRateCents)) {
    return { ok: false, reason: "no_rate" };
  }

  // Atomic: the status transition, its audit row and the surcharges commit together (withTx).
  // Side effects (outbox/notifications/emails) stay post-commit, below.
  const auditBase = await stampFromRequest({
    userId: args.approverUserId,
    action: "shift_hours.admin_approved",
    resource: "shift_hours",
  });
  const approved = await withTx(async (tx) => {
    const [row] = await tx
      .update(shiftHours)
      .set({
        status: "admin_approved",
        adminApprovedAt: new Date(),
        adminApprovedBy: args.approverUserId,
        ...(unsignedReason && { unsignedReason: sql`case when ${shiftHours.status} = 'client_signed' then null else ${unsignedReason}::text end` }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(shiftHours.id, args.hoursId),
          inArray(shiftHours.status, allowedFrom),
          ne(shiftHours.chefRateCents, 0),
          ne(shiftHours.clientRateCents, 0),
        ),
      )
      .returning({
        id: shiftHours.id,
        chefId: shiftHours.chefId,
        clientId: shiftHours.clientId,
        shiftId: shiftHours.shiftId,
        startedAt: shiftHours.startedAt,
        endedAt: shiftHours.endedAt,
        breakMinutes: shiftHours.breakMinutes,
        workedMinutes: shiftHours.workedMinutes,
        chefRateCents: shiftHours.chefRateCents,
        clientRateCents: shiftHours.clientRateCents,
        unsignedReason: shiftHours.unsignedReason,
      });
    if (!row) return null; // stale — no audit, commit a no-op tx
    const why = row.unsignedReason && { unsignedReason: row.unsignedReason };
    await recordAuditCore({ ...auditBase, resourceId: row.id, ...(why && { after: { ...(auditBase.after as object), ...why } }) }, tx);
    return { row, surcharges: await berekenEnBewaarToeslagen(tx, row) };
  });

  if (!approved) {
    return { ok: false, reason: "stale" };
  }
  const { row, surcharges } = approved;

  // Load contact info + send emails + notifications.
  const [ctx] = await db
    .select({
      chefName: chefs.fullName,
      chefEmail: chefs.email,
      chefUserId: chefs.userId,
      employmentType: chefs.employmentType,
      clientName: clients.companyName,
      clientUserId: clients.userId,
      shiftStart: shifts.startsAt,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.id, row.id))
    .limit(1);

  if (!ctx) return { ok: true };

  const payment = chefPaymentStep(ctx.employmentType);
  /** Hours × rate plus the surcharges of this side. A rule can hold for one side only. */
  const amountFor = (rateCents: number, side: "chefAmountCents" | "clientAmountCents") => {
    const own = surcharges.filter((s) => s[side] !== 0);
    const hoursCents = computeChefAmountCents(row.workedMinutes, rateCents);
    return {
      totalEur: own.reduce((sum, s) => sum + s[side], hoursCents) / 100,
      surcharges: own.map((s) => ({ label: s.label, amountEur: s[side] / 100 })),
    };
  };
  const forChef = amountFor(row.chefRateCents, "chefAmountCents");
  const forClient = amountFor(row.clientRateCents, "clientAmountCents");

  if (ctx.chefUserId) {
    await createNotification({
      userId: ctx.chefUserId,
      type: "hours_approved",
      title: "Je uren zijn goedgekeurd",
      body: payment.next,
      actionUrl: ctx.employmentType === "zzp" ? "/chef/facturen" : "/chef/hours",
      entityType: "shift_hours",
      entityId: row.id,
    });
  }
  if (ctx.chefEmail) {
    const send = await sendEmail({
      to: ctx.chefEmail,
      subject: payment.subject,
      react: HoursApprovedChefEmail({
        recipientName: ctx.chefName,
        clientName: ctx.clientName,
        shiftDate: ctx.shiftStart,
        workedHoursLabel: formatWorkedMinutes(row.workedMinutes),
        expectedAmountEur: forChef.totalEur,
        surcharges: forChef.surcharges,
        nextStep: payment.next,
      }),
    });
    if (send.ok) {
      await recordEmailMessage({
        providerMessageId: send.id,
        toEmail: ctx.chefEmail,
        template: "HoursApprovedChefEmail",
        eventKey: "hours_approved",
        entityType: "shift_hours",
        entityId: row.id,
        userId: ctx.chefUserId ?? undefined,
      });
    }
  }
  // Klant mail → the single recipient seam (contact-role routing), never a
  // hard-coded client.email. Transactional/always-on (not opt-out-able).
  {
    const to = await recipientsForClient(row.clientId, "hours_approved");
    if (to.length > 0) {
      const send = await sendEmail({
        to,
        subject: `Uren afgerond voor ${formatShiftDay(ctx.shiftStart)}`,
        react: HoursApprovedKlantEmail({
          recipientName: ctx.clientName,
          chefName: ctx.chefName,
          shiftDate: ctx.shiftStart,
          workedHoursLabel: formatWorkedMinutes(row.workedMinutes),
          amountExVatEur: forClient.totalEur,
          surcharges: forClient.surcharges,
        }),
      });
      if (send.ok) {
        for (const addr of to) {
          await recordEmailMessage({
            providerMessageId: send.id,
            toEmail: addr,
            template: "HoursApprovedKlantEmail",
            eventKey: "hours_approved",
            entityType: "shift_hours",
            entityId: row.id,
            userId: ctx.clientUserId ?? undefined,
          });
        }
      }
    }
  }

  // PR-KLANT-5: invite the klant to give feedback now that the shift is done.
  if (ctx.clientUserId) {
    await createNotification({
      userId: ctx.clientUserId,
      type: "rating_pending",
      title: `Geef feedback over ${ctx.chefName}`,
      body: "Je feedback helpt ons volgende matches beter te maken.",
      actionUrl: `/client/shifts/${row.shiftId}/rate`,
      entityType: "shift_hours",
      entityId: row.id,
    });
  }
  {
    const to = await recipientsForClient(row.clientId, "rating_pending");
    if (to.length > 0) {
      const send = await sendEmail({
        to,
        subject: `Geef feedback over ${ctx.chefName}`,
        react: RatingPendingKlantEmail({
          companyName: ctx.clientName,
          chefName: ctx.chefName,
          shiftDate: formatShiftDay(ctx.shiftStart),
          rateUrl: `${process.env.NEXT_PUBLIC_APP_URL}/client/shifts/${row.shiftId}/rate`,
        }),
      });
      if (send.ok) {
        for (const addr of to) {
          await recordEmailMessage({
            providerMessageId: send.id,
            toEmail: addr,
            template: "RatingPendingKlantEmail",
            eventKey: "rating_pending",
            entityType: "shift_hours",
            entityId: row.id,
          });
        }
      }
    }
  }

  return { ok: true };
}

export type BulkApproval = {
  approved: number;
  skipped: { hoursId: string; what: string; why: string }[];
};

/**
 * Approve several rows, one transaction each. Rows that need a look are left alone,
 * and the caller gets back which ones and why.
 */
export async function approveHoursBulk(args: {
  hoursIds: string[];
  approverUserId: string;
}): Promise<BulkApproval> {
  const result: BulkApproval = { approved: 0, skipped: [] };
  if (args.hoursIds.length === 0) return result;

  const rows = await db
    .select({
      h: shiftHours,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(inArray(shiftHours.id, args.hoursIds))
    .orderBy(asc(shifts.startsAt));

  for (const { h, chefName, clientName, shiftStart, shiftEnd } of rows) {
    let refused: ApprovalRefusal | null =
      h.status === "client_signed" ? hoursRemark({ ...h, shiftStart, shiftEnd }) : "stale";
    if (!refused) {
      try {
        const res = await approveHoursRow({ hoursId: h.id, approverUserId: args.approverUserId });
        if (!res.ok) refused = res.reason;
      } catch (e) {
        // One broken row must not stop the rows after it.
        console.error("approveHoursBulk: row failed", h.id, e);
        refused = "failed";
      }
    }
    if (refused) {
      result.skipped.push({
        hoursId: h.id,
        what: `${chefName} · ${clientName} · ${formatShiftDay(shiftStart)}`,
        why: approvalRefusedText(refused),
      });
    } else {
      result.approved++;
    }
  }
  return result;
}

/**
 * Reject a client_signed row back to the chef for correction. Both chef
 * and klant get explanatory emails. The row's status moves to
 * `admin_rejected`. The chef portal shows the chef the adminNotes and
 * lets them resubmit.
 */
export async function rejectHoursRow(args: {
  hoursId: string;
  rejecterUserId: string;
  adminNotes: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (args.adminNotes.trim().length < 5) {
    return { ok: false, reason: "reason-too-short" };
  }

  const auditBase = await stampFromRequest({
    userId: args.rejecterUserId,
    action: "shift_hours.admin_rejected",
    resource: "shift_hours",
    resourceId: args.hoursId,
    after: { adminNotes: args.adminNotes.trim() },
  });
  const updated = await withTx(async (tx) => {
    const u = await tx
      .update(shiftHours)
      .set({
        status: "admin_rejected",
        adminRejectedAt: new Date(),
        adminNotes: args.adminNotes.trim(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(shiftHours.id, args.hoursId),
          eq(shiftHours.status, "client_signed"),
        ),
      )
      .returning({ id: shiftHours.id });
    if (u.length === 0) return u; // stale — no audit
    await recordAuditCore(auditBase, tx);
    return u;
  });

  if (updated.length === 0) return { ok: false, reason: "stale" };

  const [ctx] = await db
    .select({
      placementId: shiftHours.placementId,
      clientId: shiftHours.clientId,
      chefName: chefs.fullName,
      chefEmail: chefs.email,
      chefUserId: chefs.userId,
      clientName: clients.companyName,
      clientUserId: clients.userId,
      shiftStart: shifts.startsAt,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.id, args.hoursId))
    .limit(1);

  if (!ctx) return { ok: true };

  const editUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/chef/hours/${ctx.placementId}`;

  if (ctx.chefUserId) {
    await notifyUser({
      userId: ctx.chefUserId,
      type: "hours_rejected_by_admin",
      title: "Chef & Serve heeft je uren teruggezet",
      body: args.adminNotes.trim(),
      actionUrl: "/chef/hours",
      entityType: "shift_hours",
      entityId: args.hoursId,
      push: true,
    });
  }
  if (ctx.clientUserId) {
    await createNotification({
      userId: ctx.clientUserId,
      type: "hours_rejected_by_admin",
      title: `Chef & Serve heeft uren van ${ctx.chefName} teruggezet`,
      body: "Wij coördineren met de chef — je hoeft niets te doen.",
      entityType: "shift_hours",
      entityId: args.hoursId,
    });
  }

  if (ctx.chefEmail) {
    const send = await sendEmail({
      to: ctx.chefEmail,
      subject: "Chef & Serve heeft je uren teruggezet",
      react: HoursRejectedByAdminEmail({
        recipientName: ctx.chefName,
        recipientRole: "chef",
        chefName: ctx.chefName,
        clientName: ctx.clientName,
        shiftDate: ctx.shiftStart,
        adminNote: args.adminNotes.trim(),
        editUrl,
      }),
    });
    if (send.ok) {
      await recordEmailMessage({
        providerMessageId: send.id,
        toEmail: ctx.chefEmail,
        template: "HoursRejectedByAdminEmail",
        eventKey: "hours_admin_rejected",
        entityType: "shift_hours",
        entityId: args.hoursId,
        userId: ctx.chefUserId ?? undefined,
      });
    }
  }
  // Klant mail → the single recipient seam (contact-role routing), never a
  // hard-coded client.email. Transactional/always-on (not opt-out-able).
  {
    const to = await recipientsForClient(ctx.clientId, "hours_admin_rejected");
    if (to.length > 0) {
      const send = await sendEmail({
        to,
        subject: `Uren-correctie voor ${ctx.chefName} op ${formatShiftDay(ctx.shiftStart)}`,
        react: HoursRejectedByAdminEmail({
          recipientName: ctx.clientName,
          recipientRole: "klant",
          chefName: ctx.chefName,
          clientName: ctx.clientName,
          shiftDate: ctx.shiftStart,
          adminNote: args.adminNotes.trim(),
        }),
      });
      if (send.ok) {
        for (const addr of to) {
          await recordEmailMessage({
            providerMessageId: send.id,
            toEmail: addr,
            template: "HoursRejectedByAdminEmail",
            eventKey: "hours_admin_rejected",
            entityType: "shift_hours",
            entityId: args.hoursId,
            userId: ctx.clientUserId ?? undefined,
          });
        }
      }
    }
  }

  return { ok: true };
}
