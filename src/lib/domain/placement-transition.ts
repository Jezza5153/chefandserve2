/**
 * THE status change of a placement by the office: the shift page, the dashboards, the
 * batch confirm and the AI tools all come here.
 *
 * An atomic transition with the terminal guard (never resurrect completed/cancelled), the
 * checks that can stop an accept or a confirm, the shift-status recompute and the audit row
 * in the same tx; plus the agreement with the client and the mails (placement-confirmation.ts)
 * when a placement reaches "confirmed", and the news (shift-news.tsx) when a chef is taken off.
 */
import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { withTx } from "@/lib/db/tx";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { placements } from "@/lib/db/schema";
import { stopArrivalMonitoring } from "@/lib/domain/arrival";
import { putAnswersBack } from "@/lib/domain/concept-rows";
import { recordAgreement, sendChefConfirmation, sendClientConfirmation } from "@/lib/domain/placement-confirmation";
import { checkPlacement, lockForPlacement, officeVerdict, overrideReason } from "@/lib/domain/placement-guard";
import { takenOffNews, tellShiftNews, type ShiftNewsReport } from "@/lib/domain/shift-news";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";

type TransitionStatus = "accepted" | "confirmed" | "rejected" | "cancelled";

export type TransitionResult =
  | {
      ok: true;
      changed: boolean;
      /** What the office should know but need not solve, in Dutch. */
      warnings?: string[];
      /** A chef was taken off: who has heard it and who has not. See `newsInWords`. */
      news?: ShiftNewsReport;
    }
  /** reason==='blocked' → something stands in the way; blockers are Dutch labels for the office. */
  | { ok: false; reason: string; blockers?: string[] };

export async function transitionPlacement(args: {
  placementId: string;
  newStatus: TransitionStatus;
  actorUserId: string;
  /** House rule "UPDATE … WHERE status='<expected>'": when set, the transition only fires from
   *  EXACTLY this status — a stale/double click (or an already-confirmed row) becomes a clean
   *  changed:false instead of re-firing the notify/email cascade. Optional for back-compat. */
  expectedStatus?: "proposed" | "accepted" | "confirmed";
  /** The office goes on although something stands in the way, WITH a reason (audited).
   *  overriddenBy is the auth-resolved actor — NEVER form data. */
  override?: { overriddenBy: string; reason: string };
  /** With "cancelled": the chef did not turn up, so there is nothing to tell the chef. */
  noShow?: boolean;
}): Promise<TransitionResult> {
  const now = new Date();
  const [target] = await db
    .select({ chefId: placements.chefId, shiftId: placements.shiftId })
    .from(placements)
    .where(eq(placements.id, args.placementId))
    .limit(1);
  if (!target) return { ok: true, changed: false };

  const reason = overrideReason(args.override);
  const audit = await stampFromRequest({
    userId: args.actorUserId,
    action: `placements.${args.newStatus}`,
    resource: "placements",
    resourceId: args.placementId,
  });

  const outcome = await withTx(async (tx): Promise<{ from: string; warnings: string[] } | { blockers: string[] } | null> => {
    await lockForPlacement(tx, target);
    const [before] = await tx
      .select({ status: placements.status })
      .from(placements)
      .where(eq(placements.id, args.placementId))
      .limit(1);
    if (
      !before ||
      ["completed", "cancelled"].includes(before.status) ||
      (args.expectedStatus && before.status !== args.expectedStatus)
    ) {
      return null; // terminal/stale — no-op
    }

    // Asked again at every step, also when the propose was pushed through with a reason: a day
    // off or a full shift can have come in between, and the confirm is the financial commitment.
    const goesOn = args.newStatus === "accepted" || args.newStatus === "confirmed";
    const found = goesOn ? await checkPlacement(tx, target.shiftId, [target.chefId]) : null;
    const { refused, blockers, warnings } = officeVerdict(found?.get(target.chefId) ?? [], reason);
    if (refused) return { blockers };

    // Taking a concept off: an older answer of this chef comes back.
    const answered = before.status === "draft" && goesOff(args.newStatus) ? await putAnswersBack(tx, eq(placements.id, args.placementId)) : [];
    const updated = answered.length > 0 ? answered : await tx
      .update(placements)
      .set({
        status: args.newStatus,
        respondedAt: ["accepted", "rejected"].includes(args.newStatus) ? now : undefined,
        confirmedAt: args.newStatus === "confirmed" ? now : undefined,
        cancelledAt: args.newStatus === "cancelled" ? now : undefined,
        changedFrom: null,
        beforeDraft: null,
        updatedAt: now,
      })
      .where(and(eq(placements.id, args.placementId), eq(placements.status, before.status)))
      .returning({ id: placements.id });
    if (updated.length === 0) return null;
    const agreed = args.newStatus === "confirmed" ? await recordAgreement(tx, args.placementId) : null;
    await recordAuditCore(
      agreed ? { ...audit, after: { ...(audit.after as object | null | undefined), ...agreed } } : audit,
      tx,
    );
    if (blockers.length > 0) {
      await recordAuditCore(
        {
          ...audit,
          userId: args.override!.overriddenBy,
          action: "placements.compliance_override",
          after: {
            ...(audit.after as object | null | undefined),
            reason,
            blockers,
            phase: args.newStatus === "confirmed" ? "confirm" : "accept",
          },
        },
        tx,
      );
    }
    await recomputeShiftStatus(target.shiftId, tx);
    return { from: before.status, warnings };
  });

  if (!outcome) return { ok: true, changed: false };
  if ("blockers" in outcome) return { ok: false, reason: "blocked", blockers: outcome.blockers };

  if (args.newStatus === "confirmed") {
    // Apart, so a mail to the client that fails does not keep the chef in the dark.
    await sendClientConfirmation(args.placementId).catch((e) => {
      console.error("[transitionPlacement] confirmation to the client failed:", e);
    });
    await sendChefConfirmation(args.placementId).catch((e) => {
      console.error("[transitionPlacement] confirmation to the chef failed:", e);
    });
  }

  const event = goesOff(args.newStatus) ? takenOffNews(outcome.from, args.noShow) : null;
  if (event === "chef_off" || event === "chef_no_show") {
    await stopArrivalMonitoring(target).catch((e) => console.error("[transitionPlacement] stop monitoring failed:", e));
  }
  const news = event
    ? await tellShiftNews(event, {
        shiftId: target.shiftId,
        placements: [{ id: args.placementId, was: outcome.from }],
      })
    : null;
  return {
    ok: true,
    changed: true,
    ...(outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {}),
    ...(news ? { news } : {}),
  };
}

const goesOff = (status: TransitionStatus) => status === "cancelled" || status === "rejected";
