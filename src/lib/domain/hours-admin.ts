/**
 * Admin hours operations — makes the hours→payroll value chain fully operable
 * by hand, not only via the `complete-placements` cron.
 *
 * Real-operation gaps this closes:
 *   - completePlacement: start the hours loop ON DEMAND (admin marks a confirmed
 *     placement done now, instead of waiting ≤30 min for the cron). Mirrors
 *     `workers/complete-placements.ts` for a single placement; idempotent.
 *   - adminEditHours: change the actual started/ended/break/rates on a row that
 *     is not approved yet (chef worked different hours, a typo). Approved hours
 *     are corrected in `hours-corrections.ts`.
 *   - voidHours: a no-show / cancelled-after-completion row → 'void'.
 *
 * Approving without a signature reuses `approveHoursRow` (hours.ts) with a reason, so the
 * admin can approve a row that never went through chef-submit + client-sign (e.g. the chef
 * won't act and the admin enters the hours on their behalf). All side-effects (payroll outbox + notify + email)
 * stay identical to the normal approve path.
 *
 * Every write here is atomic (withTx) + audited. Auth is the CALLER's job
 * (these helpers don't check roles) — mirrors hours.ts.
 *
 * ⚠️ Keep `completePlacement`'s draft-row shape in sync with
 * `workers/complete-placements.ts` (the worker can't import this module — it
 * runs standalone on Railway off raw env, not src/lib/env).
 */

import { and, eq, inArray, isNull, ne, notExists, notInArray, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { withTx } from "@/lib/db/tx";
import {
  chefInvoiceItems,
  invoiceLines,
  invoices,
  payrollBatches,
  payrollBatchLines,
  placements,
  shiftHourCorrections,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import { announceHoursToSign } from "@/lib/domain/hours";

/** Worked minutes = ended − started − break, floored at 0. */
function computeWorkedMinutes(startedAt: Date, endedAt: Date, breakMinutes: number): number {
  return Math.max(
    0,
    Math.floor((endedAt.getTime() - startedAt.getTime()) / 60000) - Math.max(0, breakMinutes),
  );
}

/**
 * Force-complete a CONFIRMED placement (on demand) and mint its draft
 * shift_hours row — exactly what the cron does, but for one placement now.
 * Idempotent: the shift_hours.placementId UNIQUE constraint means re-running
 * never duplicates. Returns the hours row id (new or pre-existing).
 */
export async function completePlacement(args: {
  placementId: string;
  actorUserId: string;
}): Promise<
  | { ok: true; hoursId: string | null }
  | { ok: false; reason: "not-confirmed" | "no-client" | "not-ended" }
> {
  // ----- Guard: the shift must have actually ENDED -----
  // Mirror the complete-placements worker's `ends_at < now() - 1h` invariant so we never
  // book a draft urenregel for unworked/future time (defends the admin button AND the AI tool).
  const [pre] = await db
    .select({ endsAt: shifts.endsAt })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(eq(placements.id, args.placementId))
    .limit(1);
  if (pre?.endsAt && pre.endsAt.getTime() > Date.now() - 3_600_000) {
    return { ok: false, reason: "not-ended" };
  }

  // ----- Step 1: confirmed → completed (atomic + audited) -----
  const completeAudit = await stampFromRequest({
    userId: args.actorUserId,
    action: "placement.completed",
    resource: "placement",
    resourceId: args.placementId,
    after: { via: "admin" },
  });
  const flipped = await withTx(async (tx) => {
    const u = await tx
      .update(placements)
      .set({ status: "completed", completedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(placements.id, args.placementId), eq(placements.status, "confirmed")))
      .returning({
        id: placements.id,
        shiftId: placements.shiftId,
        chefId: placements.chefId,
        chefRateCents: placements.chefRateCents,
      });
    if (u.length === 0) return u;
    await recordAuditCore(completeAudit, tx);
    return u;
  });

  if (flipped.length === 0) return { ok: false, reason: "not-confirmed" };
  const p = flipped[0];

  // ----- Step 2: insert the draft hours row (mirror the worker) -----
  const [s] = await db
    .select({
      clientId: shifts.clientId,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      chefRate: shifts.chefRateCents,
      clientRate: shifts.clientRateCents,
    })
    .from(shifts)
    .where(eq(shifts.id, p.shiftId))
    .limit(1);

  if (!s || !s.clientId) {
    // Placement is completed, but with no client/schedule we can't seed hours.
    return { ok: false, reason: "no-client" };
  }

  const chefRate = p.chefRateCents ?? s.chefRate ?? 0;
  const clientRate = s.clientRate ?? 0;
  const scheduledMinutes = Math.max(
    0,
    Math.floor((new Date(s.endsAt).getTime() - new Date(s.startsAt).getTime()) / 60000),
  );

  const inserted = await db
    .insert(shiftHours)
    .values({
      placementId: p.id,
      shiftId: p.shiftId,
      chefId: p.chefId,
      clientId: s.clientId,
      startedAt: s.startsAt,
      endedAt: s.endsAt,
      breakMinutes: 0,
      workedMinutes: scheduledMinutes,
      chefRateCents: chefRate,
      clientRateCents: clientRate,
      status: "draft",
    })
    .onConflictDoNothing({ target: shiftHours.placementId })
    .returning({ id: shiftHours.id });

  if (inserted.length > 0) {
    await recordAuditCore(
      await stampFromRequest({
        userId: args.actorUserId,
        action: "shift_hours.draft_created",
        resource: "shift_hours",
        resourceId: inserted[0].id,
        after: { placementId: p.id, via: "admin" },
      }),
    );
    return { ok: true, hoursId: inserted[0].id };
  }

  // Row already existed (cron beat us, or double click) — return it.
  const [existing] = await db
    .select({ id: shiftHours.id })
    .from(shiftHours)
    .where(eq(shiftHours.placementId, p.id))
    .limit(1);
  return { ok: true, hoursId: existing?.id ?? null };
}

/** The client signed for other numbers: sign again, or somebody of the client agreed with the new ones. */
export type SignedChoice = { kind: "sign-again" } | { kind: "client-agreed"; who: string; when: string };

/**
 * Change the actual numbers on a hours row (admin). Recomputes workedMinutes.
 * Editable ONLY while the row is not approved yet. Approved hours are read-only: they are,
 * or are about to become, a payroll obligation. `correctApprovedHours` changes those.
 * Audits before→after.
 *
 * A signature holds for the numbers it was given for. When signed hours get other times, another
 * break or another client rate, the client signs again and gets the bell and the mail for it, unless
 * `signed` says who agreed and when: that goes into the audit log. Filling in a rate that was
 * missing, and the rate of the chef, change nothing the client signed for.
 */
export async function adminEditHours(args: {
  hoursId: string;
  actorUserId: string;
  startedAt: Date;
  endedAt: Date;
  breakMinutes: number;
  chefRateCents?: number;
  clientRateCents?: number;
  adminNotes?: string | null;
  /** For the office itself, in the audit log: chef and client do not read it. */
  reason: string;
  /** Only looked at when the client has to say something about the change. Left out: sign again. */
  signed?: SignedChoice;
}): Promise<{ ok: true; signAgain: boolean } | { ok: false; reason: "end-before-start" | "reason-too-short" | "stale-or-locked" }> {
  const reason = args.reason.trim().slice(0, 1000);
  if (reason.length < 3) return { ok: false, reason: "reason-too-short" };
  if (args.endedAt.getTime() <= args.startedAt.getTime()) {
    return { ok: false, reason: "end-before-start" };
  }
  const breakMinutes = Math.max(0, args.breakMinutes);
  const workedMinutes = computeWorkedMinutes(args.startedAt, args.endedAt, breakMinutes);
  const change = {
    startedAt: args.startedAt,
    endedAt: args.endedAt,
    breakMinutes,
    workedMinutes,
    ...(args.chefRateCents != null ? { chefRateCents: args.chefRateCents } : {}),
    ...(args.clientRateCents != null ? { clientRateCents: args.clientRateCents } : {}),
  };

  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "shift_hours.admin_edited",
    resource: "shift_hours",
    resourceId: args.hoursId,
  });

  const saved = await withTx(async (tx) => {
    const [before] = await tx
      .select({
        status: shiftHours.status,
        clientSignedAt: shiftHours.clientSignedAt,
        clientSignedBy: shiftHours.clientSignedBy,
        startedAt: shiftHours.startedAt,
        endedAt: shiftHours.endedAt,
        breakMinutes: shiftHours.breakMinutes,
        workedMinutes: shiftHours.workedMinutes,
        chefRateCents: shiftHours.chefRateCents,
        clientRateCents: shiftHours.clientRateCents,
      })
      .from(shiftHours)
      .where(and(eq(shiftHours.id, args.hoursId), notInArray(shiftHours.status, ["exported", "void", "admin_approved"])))
      .for("update");
    if (!before) return null;

    const signedForOther =
      before.status === "client_signed" &&
      (before.startedAt.getTime() !== args.startedAt.getTime() ||
        before.endedAt.getTime() !== args.endedAt.getTime() ||
        before.breakMinutes !== breakMinutes ||
        (before.clientRateCents > 0 && (args.clientRateCents ?? before.clientRateCents) !== before.clientRateCents));
    const agreed = signedForOther && args.signed?.kind === "client-agreed" ? args.signed : null;
    const signAgain = signedForOther && !agreed;

    const now = new Date();
    await tx
      .update(shiftHours)
      .set({
        ...change,
        ...(args.adminNotes !== undefined ? { adminNotes: args.adminNotes } : {}),
        ...(signAgain ? { status: "submitted" as const, submittedAt: now, clientSignedAt: null, clientSignedBy: null } : {}),
        updatedAt: now,
      })
      .where(eq(shiftHours.id, args.hoursId));
    await recordAuditCore(
      {
        ...auditBase,
        before,
        after: {
          ...(auditBase.after as object),
          ...change,
          reason,
          ...(signAgain ? { status: "submitted" } : {}),
          ...(agreed ? { clientAgreed: { who: agreed.who, when: agreed.when } } : {}),
        },
      },
      tx,
    );
    return { signAgain };
  });

  if (!saved) return { ok: false, reason: "stale-or-locked" };
  if (saved.signAgain) await announceHoursToSign(args.hoursId);
  return { ok: true, signAgain: saved.signAgain };
}

/**
 * Where hours are already billed or paid. `cancellable`: that draft invoice or batch can still be cancelled.
 * `chef-invoice`: an approved invoice of the chef.
 */
export type HoursClaim =
  | { kind: "invoice"; invoiceId: string; number: string; cancellable: boolean }
  | { kind: "chef-invoice" }
  | { kind: "payroll"; cancellable: boolean };

// These only build a query, so `voidHours` can use them inside its own statement. A correction
// counts with its hours: that part is billed or paid as well.
const correctionsOf = (hoursId: string | typeof shiftHours.id) =>
  db
    .select({ id: shiftHourCorrections.id })
    .from(shiftHourCorrections)
    .where(eq(shiftHourCorrections.originalShiftHoursId, hoursId));
const liveInvoiceOf = (hoursId: string | typeof shiftHours.id) =>
  db
    .select({ id: invoices.id, number: invoices.number, status: invoices.status, issuedAt: invoices.issuedAt })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        or(eq(invoiceLines.shiftHoursId, hoursId), inArray(invoiceLines.correctionId, correctionsOf(hoursId))),
        isNull(invoiceLines.releasedAt),
        isNull(invoiceLines.creditsLineId),
        ne(invoices.status, "void"),
      ),
    )
    // An invoice or a batch that is final says more than a draft.
    .orderBy(sql`${invoices.status} = 'draft'`);
const livePayrollBatchOf = (hoursId: string | typeof shiftHours.id) =>
  db
    .select({ status: payrollBatches.status })
    .from(payrollBatchLines)
    .innerJoin(payrollBatches, eq(payrollBatches.id, payrollBatchLines.batchId))
    .where(
      and(
        or(eq(payrollBatchLines.shiftHoursId, hoursId), inArray(payrollBatchLines.correctionId, correctionsOf(hoursId))),
        ne(payrollBatchLines.status, "void"),
        ne(payrollBatches.status, "void"),
      ),
    )
    .orderBy(sql`${payrollBatches.status} = 'draft'`);

/** An invoice of a chef names its work from the moment it is approved, so there is no draft of this. */
const chefInvoiceOf = (hoursId: string | typeof shiftHours.id) =>
  db
    .select({ id: chefInvoiceItems.id })
    .from(chefInvoiceItems)
    .where(or(eq(chefInvoiceItems.shiftHoursId, hoursId), inArray(chefInvoiceItems.correctionId, correctionsOf(hoursId))));

/** What bills or pays these hours, or null. What is final comes before a draft. */
export async function findHoursClaim(hoursId: string): Promise<HoursClaim | null> {
  const [invoice] = await liveInvoiceOf(hoursId).limit(1);
  const cancellable = invoice?.status === "draft" && !invoice.issuedAt;
  if (!invoice || cancellable) {
    const [byChef] = await chefInvoiceOf(hoursId).limit(1);
    if (byChef) return { kind: "chef-invoice" };
  }
  if (invoice) return { kind: "invoice", invoiceId: invoice.id, number: invoice.number, cancellable };
  const [batch] = await livePayrollBatchOf(hoursId).limit(1);
  return batch ? { kind: "payroll", cancellable: batch.status === "draft" } : null;
}

/**
 * Void a hours row (no-show / cancelled after completion). Refuses 'exported', a row
 * that is void already, and hours on a live invoice, on an approved invoice of the chef or in a payroll
 * batch, or with a correction there: those would still be billed or paid. Corrections lapse with their hours. Audits the reason.
 */
export async function voidHours(args: {
  hoursId: string;
  actorUserId: string;
  reason: string;
}): Promise<
  | { ok: true }
  | { ok: false; reason: "reason-too-short" | "stale-or-exported" | "on-invoice" | "on-chef-invoice" | "in-payroll" }
> {
  const reason = args.reason.trim();
  if (reason.length < 3) return { ok: false, reason: "reason-too-short" };

  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "shift_hours.voided",
    resource: "shift_hours",
    resourceId: args.hoursId,
    after: { reason },
  });

  const updated = await withTx(async (tx) => {
    // Wait for a batch or a correction that is being made, so the update below sees it.
    await tx.select({ id: shiftHours.id }).from(shiftHours).where(eq(shiftHours.id, args.hoursId)).for("update");
    const u = await tx
      .update(shiftHours)
      .set({ status: "void", adminNotes: reason, updatedAt: new Date() })
      .where(
        and(
          eq(shiftHours.id, args.hoursId),
          notInArray(shiftHours.status, ["exported", "void"]),
          notExists(liveInvoiceOf(shiftHours.id)),
          notExists(chefInvoiceOf(shiftHours.id)),
          notExists(livePayrollBatchOf(shiftHours.id)),
        ),
      )
      .returning({ id: shiftHours.id });
    if (u.length === 0) return u;
    await tx
      .update(shiftHourCorrections)
      .set({ status: "rejected" })
      .where(eq(shiftHourCorrections.originalShiftHoursId, args.hoursId));
    await recordAuditCore(auditBase, tx);
    return u;
  });

  if (updated.length === 0) {
    const claim = await findHoursClaim(args.hoursId);
    if (!claim) return { ok: false, reason: "stale-or-exported" };
    const reasons = { invoice: "on-invoice", "chef-invoice": "on-chef-invoice", payroll: "in-payroll" } as const;
    return { ok: false, reason: reasons[claim.kind] };
  }
  return { ok: true };
}
