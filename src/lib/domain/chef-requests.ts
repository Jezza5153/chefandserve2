/**
 * CHEF-PR9b — chef vacation + expense REQUESTS (domain).
 *
 * Mirrors clientShiftChangeRequests: the chef asks, Maarten decides. Creation is
 * a chef self-action (ownership IS the lookup — the caller passes the chefId it
 * resolved from session.user.id); decisions are atomic status flips guarded on
 * status='pending' (reject on 0 rows), audited, and notify the chef. The owner is
 * notified on every new request. Free text (note / description) is DATA — trimmed
 * + capped, never interpreted.
 *
 * Approved time off blocks those days (`chef_availability`, source "time_off") in the same
 * transaction. It takes nobody off a shift: the office sees the booked shifts before it decides.
 */
import { and, desc, eq, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  chefExpenseClaims,
  chefVacationRequests,
  chefs,
} from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { recordAuditCore, recordAuditFromRequest, stampFromRequest } from "@/lib/audit";
import { bookedShifts, daysOf, periodProblem, writeChefDays, type BookedShift } from "@/lib/domain/chef-availability";
import { CATEGORIE_LABEL, clientOfOwnShift, recentShiftsOf, type ClaimShift } from "@/lib/domain/expense-claims";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { createNotification, createNotificationsFanOut } from "@/lib/integrations";
import { officeUserIds } from "@/lib/notifications";

const NOTE_MAX = 1000;
const clamp = (s: string | null | undefined): string | null =>
  (s ?? "").trim().slice(0, NOTE_MAX) || null;

async function notifyOwnerNewRequest(title: string, body: string, entityId: string): Promise<void> {
  await createNotificationsFanOut(await officeUserIds("chef_request"), {
    type: "chef_request",
    title,
    body,
    actionUrl: "/admin/business/chef-requests",
    entityType: "chef_requests",
    entityId,
  });
}

/* -------------------------------------------------------------------------- */
/* Vacation                                                                    */
/* -------------------------------------------------------------------------- */

export type VacationRequestInput = {
  chefId: string;
  requestedBy: string;
  kind: "payout" | "time_off";
  amountCents?: number | null;
  startDate?: string | null; // YYYY-MM-DD, a Dutch day
  /** Last day, included. Empty: only the first day. */
  endDate?: string | null;
  note?: string | null;
};

export async function createVacationRequest(
  input: VacationRequestInput,
): Promise<{ ok: boolean; id?: string; reason?: string }> {
  // Validate per kind.
  if (input.kind === "payout") {
    const cents = Math.round(input.amountCents ?? 0);
    if (!Number.isFinite(cents) || cents <= 0) return { ok: false, reason: "bad-amount" };
    if (cents > 1_000_000) return { ok: false, reason: "amount-too-large" }; // €10k sanity cap
  } else {
    if (!input.startDate) return { ok: false, reason: "missing-dates" };
    const problem = periodProblem(input.startDate, input.endDate || input.startDate);
    if (problem) return { ok: false, reason: problem };
    if (input.startDate < amsterdamDayKey(new Date())) return { ok: false, reason: "in-the-past" };
  }

  const [row] = await db
    .insert(chefVacationRequests)
    .values({
      chefId: input.chefId,
      requestedBy: input.requestedBy,
      kind: input.kind,
      amountCents: input.kind === "payout" ? Math.round(input.amountCents ?? 0) : null,
      startDate: input.kind === "time_off" ? (input.startDate ?? null) : null,
      endDate: input.kind === "time_off" ? input.endDate || input.startDate : null,
      note: clamp(input.note),
    })
    .returning({ id: chefVacationRequests.id });

  await recordAuditFromRequest({
    userId: input.requestedBy,
    action: "chef_vacation_request.created",
    resource: "chef_vacation_requests",
    resourceId: row.id,
    after: { chefId: input.chefId, kind: input.kind },
  }).catch(() => {});

  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, input.chefId) });
  await notifyOwnerNewRequest(
    `Vakantieverzoek — ${chef?.fullName ?? "een chef"}`,
    input.kind === "payout" ? "Verzoek om vakantiegeld uit te betalen." : "Verzoek om vrije dagen.",
    row.id,
  );
  return { ok: true, id: row.id };
}

export function listChefVacationRequests(chefId: string) {
  return db
    .select()
    .from(chefVacationRequests)
    .where(eq(chefVacationRequests.chefId, chefId))
    .orderBy(desc(chefVacationRequests.createdAt));
}

export async function decideVacationRequest(args: {
  id: string;
  decidedBy: string;
  decision: "approved" | "rejected";
  decisionNote?: string | null;
  /** Paying out holiday money is a decision about money, unlike time off. */
  mayDecidePayout: boolean;
}): Promise<{ ok: boolean; reason?: string }> {
  const audit = await stampFromRequest({
    userId: args.decidedBy,
    action: `chef_vacation_request.${args.decision}`,
    resource: "chef_vacation_requests",
    resourceId: args.id,
    after: { decision: args.decision },
  });
  const mine = and(
    eq(chefVacationRequests.id, args.id),
    eq(chefVacationRequests.status, "pending"),
    args.mayDecidePayout ? undefined : ne(chefVacationRequests.kind, "payout"),
  );
  const decided = await withTx(async (tx): Promise<{ chefId: string; blocked: number } | string> => {
    // Held until the end, so a second decision at the same moment finds nothing pending.
    const [request] = await tx.select().from(chefVacationRequests).where(mine).for("update");
    if (!request) return "not-pending";
    const { chefId, kind, startDate, endDate } = request;
    const timeOff =
      args.decision === "approved" && kind === "time_off" && startDate
        ? { from: startDate, to: endDate ?? startDate }
        : null;
    const problem = timeOff && periodProblem(timeOff.from, timeOff.to);
    if (problem) return problem;

    await tx
      .update(chefVacationRequests)
      .set({
        status: args.decision,
        decidedBy: args.decidedBy,
        decidedAt: new Date(),
        decisionNote: clamp(args.decisionNote),
        updatedAt: new Date(),
      })
      .where(mine);
    const blocked = timeOff
      ? await writeChefDays(tx, { chefId, days: daysOf(timeOff.from, timeOff.to), state: "blocked", source: "time_off" })
      : 0;
    await recordAuditCore(
      blocked > 0 ? { ...audit, after: { ...(audit.after as object), blockedDays: blocked } } : audit,
      tx,
    );
    return { chefId, blocked };
  });
  if (typeof decided === "string") return { ok: false, reason: decided };

  await notifyChefOfDecision(
    decided.chefId,
    "Vakantieverzoek",
    args.decision,
    decided.blocked > 0
      ? " Je staat op die dagen op niet beschikbaar. Ben je dan al ingepland, dan blijft die dienst staan tot je met kantoor belt."
      : "",
    args.decisionNote,
  );
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Expenses                                                                    */
/* -------------------------------------------------------------------------- */

export type ExpenseClaimInput = {
  chefId: string;
  requestedBy: string;
  category: "reiskosten" | "parkeren" | "ov" | "kilometers" | "overig";
  amountCents: number;
  description?: string | null;
  shiftId?: string | null;
  /** R2 key of an uploaded receipt photo (optional). */
  receiptR2Key?: string | null;
};

export async function createExpenseClaim(
  input: ExpenseClaimInput,
): Promise<{ ok: boolean; id?: string; reason?: string }> {
  const cents = Math.round(input.amountCents ?? 0);
  if (!Number.isFinite(cents) || cents <= 0) return { ok: false, reason: "bad-amount" };
  if (cents > 500_000) return { ok: false, reason: "amount-too-large" }; // €5k sanity cap

  const [row] = await db
    .insert(chefExpenseClaims)
    .values({
      chefId: input.chefId,
      requestedBy: input.requestedBy,
      category: input.category,
      amountCents: cents,
      description: clamp(input.description),
      shiftId: input.shiftId ?? null,
      receiptR2Key: input.receiptR2Key ?? null,
    })
    .returning({ id: chefExpenseClaims.id });

  await recordAuditFromRequest({
    userId: input.requestedBy,
    action: "chef_expense_claim.created",
    resource: "chef_expense_claims",
    resourceId: row.id,
    after: { chefId: input.chefId, category: input.category, amountCents: cents },
  }).catch(() => {});

  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, input.chefId) });
  await notifyOwnerNewRequest(
    `Onkostendeclaratie — ${chef?.fullName ?? "een chef"}`,
    `${CATEGORIE_LABEL[input.category]} · ${formatEuro(cents)}`,
    row.id,
  );
  return { ok: true, id: row.id };
}

export function listChefExpenseClaims(chefId: string) {
  return db
    .select()
    .from(chefExpenseClaims)
    .where(eq(chefExpenseClaims.chefId, chefId))
    .orderBy(desc(chefExpenseClaims.createdAt));
}

/** Why a decision on a claim was not saved. */
export type ClaimRefusal = "not-pending" | "not-own-shift" | "sell-without-shift" | "bad-sell-amount";

/**
 * The office decides on a claim: the only way a claim gets approved.
 *
 * With an approval comes the shift the cost belongs to, and what the client pays for it. The client
 * is always that of the shift. Without an amount the cost stays with us, and no client sees it.
 */
export async function decideExpenseClaim(args: {
  id: string;
  decidedBy: string;
  decision: "approved" | "rejected";
  /** The chef reads this. */
  decisionNote?: string | null;
  /** One of the chef's own shifts, or null for none. Left out: the shift already on the claim. */
  shiftId?: string | null;
  /** What the client pays, in cents excluding VAT. */
  sellAmountCents?: number | null;
}): Promise<{ ok: true } | { ok: false; reason: ClaimRefusal }> {
  const sell = args.decision === "approved" ? (args.sellAmountCents ?? null) : null;
  if (sell !== null && (!Number.isInteger(sell) || sell <= 0)) return { ok: false, reason: "bad-sell-amount" };

  const audit = await stampFromRequest({
    userId: args.decidedBy,
    action: `chef_expense_claim.${args.decision}`,
    resource: "chef_expense_claims",
    resourceId: args.id,
    after: { decision: args.decision },
  });
  const pending = and(eq(chefExpenseClaims.id, args.id), eq(chefExpenseClaims.status, "pending"));
  const decided = await withTx(async (tx): Promise<{ chefId: string } | ClaimRefusal> => {
    // Held until the end, so a second decision at the same moment finds nothing pending.
    const [claim] = await tx.select().from(chefExpenseClaims).where(pending).for("update");
    if (!claim) return "not-pending";

    let belongsTo = {};
    if (args.decision === "approved") {
      const shiftId = (args.shiftId === undefined ? claim.shiftId : args.shiftId) || null;
      const clientId = shiftId ? await clientOfOwnShift(tx, claim.chefId, shiftId) : null;
      if (shiftId && !clientId) return "not-own-shift";
      if (sell !== null && !clientId) return "sell-without-shift";
      belongsTo = { shiftId, clientId, sellAmountCents: sell };
    }
    await tx
      .update(chefExpenseClaims)
      .set({
        ...belongsTo,
        status: args.decision,
        decidedBy: args.decidedBy,
        decidedAt: new Date(),
        decisionNote: clamp(args.decisionNote),
        updatedAt: new Date(),
      })
      .where(pending);
    await recordAuditCore(
      { ...audit, after: { ...(audit.after as object), amountCents: claim.amountCents, ...belongsTo } },
      tx,
    );
    return { chefId: claim.chefId };
  });
  if (typeof decided === "string") return { ok: false, reason: decided };

  await notifyChefOfDecision(decided.chefId, "Onkostendeclaratie", args.decision, "", args.decisionNote);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Shared                                                                      */
/* -------------------------------------------------------------------------- */

async function notifyChefOfDecision(
  chefId: string,
  label: string,
  decision: "approved" | "rejected",
  /** What happens next, after the sentence about the decision. */
  next = "",
  /** The reason the office wrote for the chef. */
  note?: string | null,
): Promise<void> {
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, chefId) });
  if (!chef?.userId) return;
  await createNotification({
    userId: chef.userId,
    type: "chef_request_decision",
    title: `${label} ${decision === "approved" ? "goedgekeurd" : "afgewezen"}`,
    body:
      decision === "approved"
        ? `Het kantoor heeft je verzoek goedgekeurd.${next}`
        : clamp(note)
          ? `Het kantoor heeft je verzoek afgewezen. Reden: ${clamp(note)}`
          : "Het kantoor heeft je verzoek afgewezen — neem contact op bij vragen.",
    actionUrl: "/chef/declaraties",
    entityType: "chef_requests",
    entityId: chefId,
  }).catch((e) => console.error("[chef-requests] chef notify failed:", e));
}

/** Admin: all pending requests across chefs (for /admin/business/chef-requests). */
export async function listPendingChefRequests(): Promise<{
  vacation: Array<{ id: string; chefId: string; chefName: string; kind: string; amountCents: number | null; startDate: string | null; endDate: string | null; note: string | null; createdAt: Date; booked: BookedShift[] }>;
  expenses: Array<{ id: string; chefId: string; chefName: string; category: string; amountCents: number; description: string | null; receiptR2Key: string | null; createdAt: Date; shiftId: string | null; shifts: ClaimShift[] }>;
}> {
  const vac = await db
    .select({
      id: chefVacationRequests.id,
      chefId: chefVacationRequests.chefId,
      chefName: chefs.fullName,
      kind: chefVacationRequests.kind,
      amountCents: chefVacationRequests.amountCents,
      startDate: chefVacationRequests.startDate,
      endDate: chefVacationRequests.endDate,
      note: chefVacationRequests.note,
      createdAt: chefVacationRequests.createdAt,
    })
    .from(chefVacationRequests)
    .innerJoin(chefs, eq(chefs.id, chefVacationRequests.chefId))
    .where(eq(chefVacationRequests.status, "pending"))
    .orderBy(desc(chefVacationRequests.createdAt));

  const exp = await db
    .select({
      id: chefExpenseClaims.id,
      chefId: chefExpenseClaims.chefId,
      chefName: chefs.fullName,
      category: chefExpenseClaims.category,
      amountCents: chefExpenseClaims.amountCents,
      description: chefExpenseClaims.description,
      receiptR2Key: chefExpenseClaims.receiptR2Key,
      createdAt: chefExpenseClaims.createdAt,
      shiftId: chefExpenseClaims.shiftId,
    })
    .from(chefExpenseClaims)
    .innerJoin(chefs, eq(chefs.id, chefExpenseClaims.chefId))
    .where(eq(chefExpenseClaims.status, "pending"))
    .orderBy(desc(chefExpenseClaims.createdAt));

  // For time off: the shifts in that period on which the chef already is. A payout has no dates.
  const withDays = vac.flatMap(({ chefId, startDate, endDate }) =>
    startDate ? [{ chefId, from: startDate, to: endDate ?? startDate }] : [],
  );
  const booked =
    withDays.length > 0
      ? await bookedShifts(
          withDays.map((r) => r.chefId),
          withDays.map((r) => r.from).sort()[0]!,
          withDays.map((r) => r.to).sort().at(-1)!,
        )
      : [];
  const during = (r: (typeof vac)[number]) =>
    booked.filter(({ chefId, startsAt }) => {
      const day = amsterdamDayKey(startsAt);
      return chefId === r.chefId && r.startDate !== null && day >= r.startDate && day <= (r.endDate ?? r.startDate);
    });

  // For a cost: the shifts it can belong to.
  const shiftsOf = await recentShiftsOf([...new Set(exp.map((c) => c.chefId))]);
  return {
    vacation: vac.map((r) => ({ ...r, booked: during(r) })),
    expenses: exp.map((c) => ({ ...c, shifts: shiftsOf.get(c.chefId) ?? [] })),
  };
}
