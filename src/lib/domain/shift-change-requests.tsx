/**
 * Client shift change/cancel requests + submission self-cancel (PR-KLANT-2).
 *
 * The klant is never trapped: until a shift begins they can request a change
 * or cancellation, and they can retract a still-pending portal submission.
 * Chefs are already committed to real shifts, so change/cancel are REQUESTS
 * that Chef & Serve mediates — never an instant mutation.
 *
 * Plain domain functions (no "use server"); page-level server actions wrap
 * these after resolving the session → ownership. All emails route through
 * recipientsForClient() (klant) / recipientsFor() (admin) per the seam rule.
 */

import { and, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  recordAuditCore,
  recordAuditFromRequest,
  stampFromRequest,
} from "@/lib/audit";
import { withTx } from "@/lib/db/tx";
import {
  cancelShiftAndPlacements,
  recomputeShiftStatus,
} from "@/lib/domain/shift-status";
import {
  chefs,
  clientShiftChangeRequests,
  clientSubmissions,
  clients,
  placements,
  shifts,
} from "@/lib/db/schema";
import { ClientChangeRequestAdminEmail } from "@/emails/ClientChangeRequestAdminEmail";
import { ClientChangeRequestOutcomeKlantEmail } from "@/emails/ClientChangeRequestOutcomeKlantEmail";
import {
  cancelCostsShown,
  cancellationCostForShift,
  shownCostText,
  type CancellationCost,
  type ShownCost,
} from "@/lib/domain/cancellation-cost";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { formatDutchDay } from "@/lib/dutch-time";
import { sendEmail, formatShiftWhen } from "@/lib/email";
import { createNotification, recordEmailMessage } from "@/lib/integrations";
import { formatShiftRole } from "@/lib/labels";
import { recipientsFor, tellOffice } from "@/lib/notifications";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "";

export type ShiftChangeKind = "change" | "cancel";

type CreateArgs = {
  shiftId: string;
  clientId: string;
  requestedBy: string;
  kind: ShiftChangeKind;
  reason: string;
  /** Optional structured payload, e.g. { topic, startsAt, headcount }. */
  proposedChange?: Record<string, unknown> | null;
  /** What the cancel form showed, see readShownCost(). Only compared: what is kept is worked out here. */
  shownCost?: ShownCost;
};

type CreateResult =
  | { ok: true; id: string }
  | { ok: false; error: "duplicate" | "invalid" | "not_found" | "closed" | "db" }
  /** Nothing is stored: the client has not seen what cancelling costs now. */
  | { ok: false; error: "cost_changed"; cost: CancellationCost };

const hasBegun = (shift: { startsAt: Date }, now = new Date()) => shift.startsAt.getTime() <= now.getTime();

/** The bell next to the mail to the office. The request itself stands, also when this fails. */
const ringOffice = (bell: Parameters<typeof tellOffice>[1]) =>
  tellOffice("client_portal_request", bell).catch((e) => console.error("[shift-change] office bell failed:", e));

/**
 * File a change/cancel request for an existing shift. Enforces:
 *   - ownership (shift must belong to clientId)
 *   - reason >= 5 chars
 *   - the shift is still on and has not begun yet: after that it is a phone call
 *   - one OPEN request per shift per kind (pre-check + unique-index backstop)
 *   - while the form shows what cancelling costs: the client has read the costs that count now
 */
export async function createShiftChangeRequest(
  args: CreateArgs,
): Promise<CreateResult> {
  const now = new Date();
  const reason = args.reason.trim();
  if (reason.length < 5) return { ok: false, error: "invalid" };

  const [shift] = await db
    .select()
    .from(shifts)
    .where(eq(shifts.id, args.shiftId))
    .limit(1);
  if (!shift || shift.clientId !== args.clientId) {
    return { ok: false, error: "not_found" };
  }
  if (shift.status === "cancelled" || hasBegun(shift, now)) return { ok: false, error: "closed" };

  // Pre-check: any open request of this kind already?
  const existing = await db
    .select({ id: clientShiftChangeRequests.id })
    .from(clientShiftChangeRequests)
    .where(
      and(
        eq(clientShiftChangeRequests.shiftId, args.shiftId),
        eq(clientShiftChangeRequests.kind, args.kind),
        inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]),
      ),
    )
    .limit(1);
  if (existing.length > 0) return { ok: false, error: "duplicate" };

  const cost =
    args.kind === "cancel" && cancelCostsShown()
      ? await cancellationCostForShift(args.shiftId, args.clientId, now)
      : null;
  const seen = args.shownCost;
  if (cost && !(seen && seen.percent === cost.percent && seen.cents === cost.cents)) {
    return { ok: false, error: "cost_changed", cost };
  }
  const shown = { shownCostPercent: cost?.percent ?? null, shownCostCents: cost?.cents ?? null };

  let reqId: string;
  try {
    const [row] = await db
      .insert(clientShiftChangeRequests)
      .values({
        shiftId: args.shiftId,
        clientId: args.clientId,
        requestedBy: args.requestedBy,
        kind: args.kind,
        reason,
        proposedChange: (args.proposedChange ?? null) as never,
        ...shown,
      })
      .returning({ id: clientShiftChangeRequests.id });
    reqId = row.id;
  } catch (err) {
    // Unique-index backstop (race against the pre-check).
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("client_shift_change_open_unique") || msg.includes("23505")) {
      return { ok: false, error: "duplicate" };
    }
    console.error("[shift-change] insert failed:", msg);
    return { ok: false, error: "db" };
  }

  await recordAuditFromRequest({
    userId: args.requestedBy,
    action: args.kind === "cancel" ? "client_shift_change.cancel_requested" : "client_shift_change.change_requested",
    resource: "client_shift_change_requests",
    resourceId: reqId,
    after: { shiftId: args.shiftId, kind: args.kind, reason, ...(cost ? shown : {}) },
  });

  // Notify admins (reuse the existing klant-request route).
  const [client] = await db
    .select({ companyName: clients.companyName })
    .from(clients)
    .where(eq(clients.id, args.clientId))
    .limit(1);
  const shiftWhen = formatShiftWhen(shift.startsAt, shift.endsAt);
  const shiftRole = formatShiftRole(shift.roleNeeded);
  await ringOffice({
    type: "client_shift_change_requested",
    title: `${client?.companyName ?? "Een klant"} wil een dienst ${args.kind === "cancel" ? "annuleren" : "wijzigen"}`,
    body: `${shiftRole}, ${shiftWhen}`,
    actionUrl: "/admin/business/inbox",
    entityType: "client_shift_change_requests",
    entityId: reqId,
  });
  const adminEmails = await recipientsFor("client_portal_request");
  if (adminEmails.length > 0) {
    const send = await sendEmail({
      to: adminEmails,
      subject: `${args.kind === "cancel" ? "Annuleringsverzoek" : "Wijzigingsverzoek"} van ${client?.companyName ?? "klant"}`,
      react: (
        <ClientChangeRequestAdminEmail
          companyName={client?.companyName ?? "Klant"}
          kind={args.kind}
          shiftWhen={shiftWhen}
          shiftRole={shiftRole}
          reason={reason}
          shownCost={cost && shownCostText(cost)}
          adminUrl={`${APP_URL}/admin/business/inbox`}
        />
      ),
    });
    if (send.ok) {
      for (const to of adminEmails) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: to,
          template: "ClientChangeRequestAdminEmail",
          eventKey: "client_shift_change_requested",
          entityType: "client_shift_change_requests",
          entityId: reqId,
        });
      }
    }
  }

  return { ok: true, id: reqId };
}

type CancelSubmissionResult =
  | { ok: true }
  | { ok: false; error: "not_found" | "wrong_status" | "not_owner" };

/**
 * Klant retracts a still-pending portal submission. Only their own
 * (source='client_portal' + client id) and only while new/triaged.
 */
export async function cancelClientSubmission(args: {
  submissionId: string;
  client: { id: string; companyName: string };
  requestedBy: string;
  reason: string;
}): Promise<CancelSubmissionResult> {
  const [sub] = await db
    .select()
    .from(clientSubmissions)
    .where(eq(clientSubmissions.id, args.submissionId))
    .limit(1);
  if (!sub) return { ok: false, error: "not_found" };
  // PR-AUDIT-1: own by client_id FK, not the non-unique companyName string.
  if (sub.source !== "client_portal" || sub.clientId !== args.client.id) {
    return { ok: false, error: "not_owner" };
  }

  // Atomic transition — only retract a still-open submission.
  const updated = await db
    .update(clientSubmissions)
    .set({
      status: "cancelled_by_client",
      cancelledByClientAt: new Date(),
      cancelledByClientReason: args.reason.trim() || null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(clientSubmissions.id, args.submissionId),
        inArray(clientSubmissions.status, ["new", "triaged"]),
      ),
    )
    .returning({ id: clientSubmissions.id });
  if (updated.length === 0) return { ok: false, error: "wrong_status" };

  await recordAuditFromRequest({
    userId: args.requestedBy,
    action: "client_submission.cancelled_by_client",
    resource: "client_submissions",
    resourceId: args.submissionId,
    after: { reason: args.reason.trim() || null },
  });

  // Tell admins it was retracted (silent if no route configured).
  const role = requestRoleLabel(sub.roleRequested);
  const when = sub.dateNeeded?.replace(/\d{4}-\d{2}-\d{2}/g, (day) =>
    formatDutchDay(day, { day: "numeric", month: "long", year: "numeric" }),
  );
  await ringOffice({
    type: "client_request_withdrawn",
    title: `${args.client.companyName} heeft een aanvraag ingetrokken`,
    body: [role, when].filter(Boolean).join(", "),
    actionUrl: `/admin/business/inbox/client/${args.submissionId}`,
    entityType: "client_submissions",
    entityId: args.submissionId,
  });
  const adminEmails = await recipientsFor("client_portal_request");
  if (adminEmails.length > 0) {
    const send = await sendEmail({
      to: adminEmails,
      subject: `Aanvraag ingetrokken door ${args.client.companyName}`,
      react: (
        <div>
          <h1>{`${args.client.companyName} heeft een aanvraag ingetrokken`}</h1>
          <p>
            <strong>Rol:</strong> {role}
            <br />
            <strong>Datum:</strong> {when ?? "—"}
            <br />
            <strong>Reden:</strong> {args.reason.trim() || "(geen opgegeven)"}
          </p>
        </div>
      ),
    });
    if (send.ok) {
      for (const to of adminEmails) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: to,
          template: "ClientSubmissionCancelledInline",
          eventKey: "client_portal_request",
          entityType: "client_submissions",
          entityId: args.submissionId,
        });
      }
    }
  }

  return { ok: true };
}

type DecideResult =
  | { ok: true; kind: ShiftChangeKind; shiftId: string }
  | { ok: false; error: "not_found" | "wrong_status" | "started" };

/**
 * Admin decides a shift change/cancel request. Marks the row + emails the
 * klant the outcome.
 *
 * APPROVING a `cancel` request ACTUALLY cancels the shift (+ all live
 * placements) in the SAME transaction as the decision stamp, and tells every
 * chef who was asked or on it. Shares the cancel logic with the admin
 * "Dienst annuleren" action (`cancelShiftAndPlacements`). APPROVING a `change`
 * request changes nothing on the shift: a person agrees it with the chef and
 * does it by hand. So the klant reads "akkoord, wij passen het aan", never
 * "doorgevoerd".
 *
 * Once the shift has begun a `cancel` request can no longer be approved: a chef may be
 * at work, and the cancellation would take those hours away.
 */
export async function decideShiftChangeRequest(args: {
  requestId: string;
  decidedBy: string;
  decision: "approved" | "rejected";
  decisionNotes?: string | null;
}): Promise<DecideResult> {
  const [req] = await db
    .select()
    .from(clientShiftChangeRequests)
    .where(eq(clientShiftChangeRequests.id, args.requestId))
    .limit(1);
  if (!req) return { ok: false, error: "not_found" };
  const [shift] = await db.select().from(shifts).where(eq(shifts.id, req.shiftId)).limit(1);

  const notes = args.decisionNotes?.trim() || null;
  // Only an APPROVED cancel request triggers a real shift cancellation.
  const shouldCancelShift = args.decision === "approved" && req.kind === "cancel";
  if (shouldCancelShift && shift && shift.status !== "cancelled" && hasBegun(shift)) {
    return { ok: false, error: "started" };
  }

  const decisionAudit = await stampFromRequest({
    userId: args.decidedBy,
    action:
      args.decision === "approved"
        ? "client_shift_change.approved"
        : "client_shift_change.rejected",
    resource: "client_shift_change_requests",
    resourceId: args.requestId,
    after: { decision: args.decision, decisionNotes: notes },
  });
  const cancelAudit = shouldCancelShift
    ? await stampFromRequest({
        userId: args.decidedBy,
        action: "shifts.cancelled",
        resource: "shifts",
        resourceId: req.shiftId,
        after: { reason: notes, via: "client_change_request", requestId: args.requestId },
      })
    : null;

  // Atomic: decision stamp + (when approving a cancel) the shift+placements
  // cancel + both audits, all-or-nothing. Email/notify stay post-commit.
  const result = await withTx(async (tx) => {
    const u = await tx
      .update(clientShiftChangeRequests)
      .set({
        status: args.decision,
        decidedAt: new Date(),
        decidedBy: args.decidedBy,
        decisionNotes: notes,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(clientShiftChangeRequests.id, args.requestId),
          inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]),
        ),
      )
      .returning({ id: clientShiftChangeRequests.id });
    if (u.length === 0) return { decided: false as const };

    await recordAuditCore(decisionAudit, tx);

    let chefsToTell: ChefOnShift[] = [];
    if (shouldCancelShift && cancelAudit) {
      // Read before the cancel: afterwards everybody has the same status, also
      // chefs who had already dropped out.
      chefsToTell = await tx
        .select({
          status: placements.status,
          chefName: chefs.fullName,
          chefEmail: chefs.email,
          chefUserId: chefs.userId,
        })
        .from(placements)
        .innerJoin(chefs, eq(chefs.id, placements.chefId))
        .where(
          and(
            eq(placements.shiftId, req.shiftId),
            inArray(placements.status, ["proposed", "accepted", "confirmed"]),
          ),
        );
      // Guard the shift cancel inside the SAME tx. If it was already cancelled
      // we still honour the decision (idempotent) — just skip the audit.
      const { changed } = await cancelShiftAndPlacements(req.shiftId, notes, tx);
      if (changed) await recordAuditCore(cancelAudit, tx);
    }
    return { decided: true as const, chefsToTell };
  });

  if (!result.decided) return { ok: false, error: "wrong_status" };

  // Recompute is a no-op for a cancelled shift (it stays cancelled) but keeps
  // the call-site honest + future-proof.
  if (shouldCancelShift) await recomputeShiftStatus(req.shiftId);

  // Outcome email + notification to the klant.
  const [client] = await db
    .select({ companyName: clients.companyName, contactName: clients.contactName, userId: clients.userId })
    .from(clients)
    .where(eq(clients.id, req.clientId))
    .limit(1);

  const kindWord = req.kind === "cancel" ? "annulering" : "wijziging";
  // Approved, but a person still has to do it.
  const agreed = args.decision === "approved" && req.kind === "change";
  const to = await recipientsForClient(req.clientId, "client_shift_change_requested");
  if (shift && to.length > 0) {
    const send = await sendEmail({
      to,
      subject: agreed
        ? "Akkoord met uw wijziging, wij passen het aan"
        : args.decision === "approved"
          ? "Annulering doorgevoerd"
          : `${req.kind === "cancel" ? "Annulering" : "Wijziging"} niet doorgevoerd`,
      react: (
        <ClientChangeRequestOutcomeKlantEmail
          contactName={client?.contactName}
          companyName={client?.companyName ?? "uw bedrijf"}
          kind={req.kind}
          outcome={args.decision}
          shiftWhen={formatShiftWhen(shift.startsAt, shift.endsAt)}
          shiftRole={formatShiftRole(shift.roleNeeded)}
          decisionNotes={notes}
          shiftUrl={`${APP_URL}/client/shifts/${req.shiftId}`}
        />
      ),
    });
    if (send.ok) {
      for (const addr of to) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: addr,
          template: "ClientChangeRequestOutcomeKlantEmail",
          eventKey: "client_shift_change_requested",
          entityType: "client_shift_change_requests",
          entityId: args.requestId,
        });
      }
    }
  }
  if (client?.userId) {
    await createNotification({
      userId: client.userId,
      type: "client_shift_change_decided",
      title: agreed
        ? "Akkoord met je wijziging, wij passen het aan"
        : `Je ${kindWord} is ${args.decision === "approved" ? "" : "niet "}doorgevoerd`,
      body: agreed
        ? ["Tot die tijd blijft de dienst staan zoals hij nu is.", notes].filter(Boolean).join(" ")
        : (notes ?? undefined),
      actionUrl: `/client/shifts/${req.shiftId}`,
      entityType: "client_shift_change_requests",
      entityId: args.requestId,
    });
  }

  if (shift) {
    await tellChefsShiftIsOff({
      shift,
      companyName: client?.companyName ?? "de klant",
      reason: notes,
      chefs: result.chefsToTell,
    });
  }

  return { ok: true, kind: req.kind, shiftId: req.shiftId };
}

type ChefOnShift = {
  status: string;
  chefName: string;
  chefEmail: string | null;
  chefUserId: string | null;
};

/**
 * Mail + bell to the chefs of a cancelled shift. A chef who had only been asked
 * gets a neutral message without the reason; who said yes gets the cancellation.
 */
async function tellChefsShiftIsOff(args: {
  shift: typeof shifts.$inferSelect;
  companyName: string;
  reason: string | null;
  chefs: ChefOnShift[];
}): Promise<void> {
  const { shift, companyName, reason } = args;
  const shiftWhen = formatShiftWhen(shift.startsAt, shift.endsAt);
  const role = formatShiftRole(shift.roleNeeded);
  for (const chef of args.chefs) {
    const onlyAsked = chef.status === "proposed";
    const firstName = chef.chefName.split(" ")[0];
    try {
      if (chef.chefEmail) {
        const send = await sendEmail({
          to: chef.chefEmail,
          subject: onlyAsked
            ? `Deze dienst gaat niet door: ${role} bij ${companyName}`
            : `Shift geannuleerd: ${role} bij ${companyName}`,
          react: onlyAsked ? (
            <div>
              <h1>Deze dienst gaat niet door</h1>
              <p>
                {`Beste ${firstName}, we vroegen je voor de dienst op ${shiftWhen} bij ${companyName}.`}
              </p>
              <p>Deze dienst gaat niet door. Je hoeft niets te doen.</p>
              <p>Wij nemen contact op zodra er een nieuwe dienst is die bij je past.</p>
            </div>
          ) : (
            <div>
              <h1>Shift geannuleerd</h1>
              <p>
                {`Beste ${firstName}, de shift op ${shiftWhen} bij ${companyName} is geannuleerd.`}
              </p>
              {reason ? <p>{`Reden: ${reason}`}</p> : null}
              <p>Onze excuses voor het ongemak. Wij nemen contact op zodra er een nieuwe shift is.</p>
            </div>
          ),
        });
        if (send.ok) {
          await recordEmailMessage({
            providerMessageId: send.id,
            toEmail: chef.chefEmail,
            template: "ShiftCancelledByAdminChefInline",
            eventKey: "shift_cancelled",
            entityType: "shift",
            entityId: shift.id,
            userId: chef.chefUserId ?? undefined,
          });
        }
      }
      if (chef.chefUserId) {
        await createNotification({
          userId: chef.chefUserId,
          type: "shift_cancelled",
          title: onlyAsked
            ? `Dienst bij ${companyName} gaat niet door`
            : `Shift geannuleerd bij ${companyName}`,
          body: onlyAsked ? `${shiftWhen}. Je hoeft niets te doen.` : shiftWhen,
          actionUrl: "/chef/shifts",
          entityType: "shift",
          entityId: shift.id,
        });
      }
    } catch (e) {
      console.error("[tellChefsShiftIsOff] failed:", e);
    }
  }
}
