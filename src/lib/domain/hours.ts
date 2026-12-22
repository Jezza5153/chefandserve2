/**
 * Hours domain helpers — PR-CHEF-1 + PR-CHEF-3 + PR-CHEF-7 (corrections).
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

import { and, asc, eq, inArray, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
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
  notifyUser,
  recordEmailMessage,
} from "@/lib/integrations";

import { HoursApprovedChefEmail } from "@/emails/HoursApprovedChefEmail";
import { HoursApprovedKlantEmail } from "@/emails/HoursApprovedKlantEmail";
import { HoursRejectedByAdminEmail } from "@/emails/HoursRejectedByAdminEmail";
import { HoursSubmittedKlantEmail } from "@/emails/HoursSubmittedKlantEmail";
import { RatingPendingKlantEmail } from "@/emails/RatingPendingKlantEmail";

type HoursToReview = Pick<
  ShiftHours,
  | "startedAt"
  | "endedAt"
  | "breakMinutes"
  | "chefRateCents"
  | "clientRateCents"
  | "chefNotes"
  | "clientNotes"
> & { shiftStart: Date; shiftEnd: Date };

/** Worked minutes minus planned minutes. */
export function deviationMinutes(row: HoursToReview): number {
  const planned = row.shiftEnd.getTime() - row.shiftStart.getTime();
  const worked = row.endedAt.getTime() - row.startedAt.getTime();
  return Math.round((worked - planned) / 60000) - row.breakMinutes;
}

/**
 * What a person has to look at before these hours may be approved; null when
 * nothing stands out. Only rows without a remark can be approved from the queue
 * in one click or in bulk, the rest goes through the detail page.
 */
export function hoursRemark(
  row: HoursToReview,
): Exclude<ApprovalRefusal, "stale" | "failed"> | null {
  if (!row.chefRateCents || !row.clientRateCents) return "no_rate";
  if (Math.abs(deviationMinutes(row)) > 30) return "deviates";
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
      scheduledStart: clockTime(row.shiftStart),
      scheduledEnd: clockTime(row.shiftEnd),
      actualStart: clockTime(row.startedAt),
      actualEnd: clockTime(row.endedAt),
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

/**
 * No time zone on purpose: the chef's form stores the typed clock time as server time
 * and the page where the client signs prints it the same way. Mail and page must agree.
 */
function clockTime(d: Date): string {
  return d.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" });
}

/**
 * Approve a single shift_hours row. Atomic. Idempotent on outbox.
 * Every approve button uses this, so every approval has the same checks and mails.
 */
export async function approveHoursRow(args: {
  hoursId: string;
  approverUserId: string;
  /**
   * Source statuses the row may be in to approve. Default: only `client_signed`
   * (the normal flow). Admin finalize/override widens this so a row that never
   * went through chef-submit + client-sign can still be approved (admin enters
   * the hours on the chef's behalf). All side-effects stay identical.
   */
  fromStatuses?: readonly HoursStatus[];
}): Promise<{ ok: true } | { ok: false; reason: "no_rate" | "stale" }> {
  const allowedFrom: HoursStatus[] = args.fromStatuses
    ? [...args.fromStatuses]
    : ["client_signed"];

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

  // Atomic: the status transition + its audit row commit together (withTx).
  // Side effects (outbox/notifications/emails) stay post-commit, below.
  const auditBase = await stampFromRequest({
    userId: args.approverUserId,
    action: "shift_hours.admin_approved",
    resource: "shift_hours",
  });
  const updated = await withTx(async (tx) => {
    const u = await tx
      .update(shiftHours)
      .set({
        status: "admin_approved",
        adminApprovedAt: new Date(),
        adminApprovedBy: args.approverUserId,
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
        workedMinutes: shiftHours.workedMinutes,
        chefRateCents: shiftHours.chefRateCents,
        clientRateCents: shiftHours.clientRateCents,
      });
    if (u.length === 0) return u; // stale — no audit, commit a no-op tx
    await recordAuditCore({ ...auditBase, resourceId: u[0].id }, tx);
    return u;
  });

  if (updated.length === 0) {
    return { ok: false, reason: "stale" };
  }
  const row = updated[0];

  // Surcharges are frozen HERE, right after approval, and never recomputed afterwards: an
  // approved hour gets invoiced and paid out, so a rule edited in March must not restate
  // what was billed in January. With no rules switched on this is a no-op and every amount
  // stays exactly what it was. It must not be able to break an approval that already
  // committed, hence the catch.
  await bewaarToeslagenVoorGoedgekeurdeUren(row.id).catch((e) => {
    console.error("toeslagberekening mislukt (goedkeuring staat wel)", row.id, e);
  });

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
  const chefAmount =
    computeChefAmountCents(row.workedMinutes, row.chefRateCents) / 100;
  const clientAmount =
    computeChefAmountCents(row.workedMinutes, row.clientRateCents) / 100;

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
        expectedAmountEur: chefAmount,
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
        subject: `Uren afgerond voor ${formatShiftDay(ctx.shiftStart)} — factuur volgt`,
        react: HoursApprovedKlantEmail({
          recipientName: ctx.clientName,
          chefName: ctx.chefName,
          shiftDate: ctx.shiftStart,
          workedHoursLabel: formatWorkedMinutes(row.workedMinutes),
          amountExVatEur: clientAmount,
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

/**
 * Compute and freeze the surcharges for an approved hours row.
 *
 * Reads the times off the SHIFT rather than the hours row, because a surcharge window is
 * about when the work actually happened. `leadTimeHours` comes from when the shift was
 * created versus when it starts — that is what makes a booking "spoed".
 *
 * Separate function so it can be smoked on its own, and so a failure here is visibly a
 * surcharge failure rather than an approval failure.
 */
export async function bewaarToeslagenVoorGoedgekeurdeUren(hoursId: string): Promise<void> {
  const [rij] = await db
    .select({
      startedAt: shiftHours.startedAt,
      endedAt: shiftHours.endedAt,
      breakMinutes: shiftHours.breakMinutes,
      chefRateCents: shiftHours.chefRateCents,
      clientRateCents: shiftHours.clientRateCents,
      shiftStart: shifts.startsAt,
      shiftCreated: shifts.createdAt,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.id, hoursId))
    .limit(1);
  if (!rij?.startedAt || !rij?.endedAt) return;

  const leadTimeHours = rij.shiftCreated
    ? Math.max(0, Math.round((new Date(rij.shiftStart).getTime() - new Date(rij.shiftCreated).getTime()) / 3_600_000))
    : null;

  await berekenEnBewaarToeslagen({
    shiftHoursId: hoursId,
    van: new Date(rij.startedAt),
    tot: new Date(rij.endedAt),
    pauzeMinuten: rij.breakMinutes ?? 0,
    baseClientRateCents: rij.clientRateCents,
    baseChefRateCents: rij.chefRateCents,
    leadTimeHours,
  });
}
