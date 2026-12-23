/**
 * planner-intel — PLANNER-1. Thin composition for the planner cockpit (/admin/planning).
 * No new urgency math — direct queries for the planner's day-to-day queues (intake,
 * accepted-not-confirmed, open slots in the next 48h / 7d) + matching.rankChefsForShift
 * for the single most-urgent open shift. Deterministic; counts + the live roster only.
 *
 * A filled place: report-definitions.ts. "Days" are whole Dutch days; the report ends
 * yesterday, as the other report figures do.
 */
import { and, asc, eq, gt, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import {
  chefs,
  clientShiftChangeRequests,
  clients,
  placements,
  shifts,
} from "@/lib/db/schema";
import { countInbox } from "@/lib/domain/conversions";
import { rankChefsForShift, type MatchResult } from "@/lib/domain/matching";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import { agreedShift, filledPlaces } from "@/lib/domain/report-definitions";
import { amsterdamMidnightUtc } from "@/lib/dutch-time";

export type UrgentShift = {
  id: string;
  clientName: string | null;
  startsAt: Date;
  roleNeeded: string;
  headcount: number;
  confirmed: number;
  open: number;
  city: string | null;
};

/** A placement row in one of the planner's work-queues (confirm / chase). */
export type QueuedPlacement = {
  placementId: string;
  shiftId: string;
  chefName: string;
  clientName: string | null;
  startsAt: Date;
  roleNeeded: string;
  /** Hours since the proposal went out (chase-queue only). */
  ageHours?: number;
};

export type PendingChangeRequest = {
  id: string;
  shiftId: string;
  kind: string;
  clientName: string | null;
  createdAt: Date;
};

export type PlannerCockpit = {
  /** `clients`: new ones, and the ones we have who still wait for an answer. */
  intake: { chefs: number; clients: number; total: number };
  acceptedUnconfirmed: number;
  /** Placements still 'proposed' — chefs who haven't said ja/nee yet (hesitation depth). */
  proposedPending: number;
  /** Work-queue: accepted placements awaiting the planner's confirm (inline action). */
  toConfirm: QueuedPlacement[];
  /** Work-queue: proposals the chef hasn't answered, oldest first (chase). */
  awaitingChef: QueuedPlacement[];
  /** Pending klant change/cancel requests — can invalidate a shift you're about to fill. */
  pendingChangeRequests: PendingChangeRequest[];
  open48h: UrgentShift[];
  open48hSlots: number;
  open7dCount: number;
  /** Match suggestions for the top N most-urgent open shifts (bounded fan-out). */
  /** `keptOut`: see `rankChefsForShift`. */
  topMatches: { shift: UrgentShift; matches: MatchResult[]; keptOut: string[] }[];
};

export async function getPlannerCockpit(now: Date = new Date()): Promise<PlannerCockpit> {
  const in48h = new Date(now.getTime() + 48 * 3600 * 1000);
  const s = alias(shifts, "s"); // the name report-definitions expects
  // A request of a klant is work for the planner too, so it is in these lists.
  const underfilled = and(
    gt(s.startsAt, now),
    sql`${s.status} not in ('cancelled','completed')`,
    sql`${filledPlaces} < ${s.headcount}`,
  );
  const onLiveShift = (status: "accepted" | "proposed") =>
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(and(eq(placements.status, status), ne(shifts.status, "cancelled")));

  // Shared shape for the two placement work-queues (confirm + chase).
  const queueSelect = {
    placementId: placements.id,
    shiftId: placements.shiftId,
    chefName: chefs.fullName,
    clientName: clients.companyName,
    startsAt: shifts.startsAt,
    roleNeeded: shifts.roleNeeded,
    proposedAt: placements.proposedAt,
  };

  const [inbox, [accepted], [proposed], toConfirmRows, awaitingRows, changeReqRows, open48h, [open7d]] = await Promise.all([
    countInbox(),
    onLiveShift("accepted"),
    onLiveShift("proposed"),
    db
      .select(queueSelect)
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .leftJoin(clients, eq(clients.id, shifts.clientId))
      .where(and(eq(placements.status, "accepted"), ne(shifts.status, "cancelled"), gt(shifts.startsAt, now)))
      .orderBy(asc(shifts.startsAt))
      .limit(8),
    db
      .select(queueSelect)
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .leftJoin(clients, eq(clients.id, shifts.clientId))
      .where(and(eq(placements.status, "proposed"), ne(shifts.status, "cancelled"), gt(shifts.startsAt, now)))
      .orderBy(asc(placements.proposedAt))
      .limit(8),
    db
      .select({
        id: clientShiftChangeRequests.id,
        shiftId: clientShiftChangeRequests.shiftId,
        kind: clientShiftChangeRequests.kind,
        clientName: clients.companyName,
        createdAt: clientShiftChangeRequests.createdAt,
      })
      .from(clientShiftChangeRequests)
      .innerJoin(shifts, eq(shifts.id, clientShiftChangeRequests.shiftId))
      .leftJoin(clients, eq(clients.id, clientShiftChangeRequests.clientId))
      .where(
        and(
          inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]),
          // Liveness: requests on past/cancelled shifts would otherwise nag forever AND starve
          // the oldest-first cap, hiding NEW actionable requests (review finding).
          gt(shifts.startsAt, now),
          sql`${shifts.status} not in ('cancelled','completed')`,
        ),
      )
      .orderBy(asc(clientShiftChangeRequests.createdAt))
      .limit(5),
    db
      .select({
        id: s.id,
        clientName: clients.companyName,
        startsAt: s.startsAt,
        roleNeeded: s.roleNeeded,
        headcount: s.headcount,
        confirmed: sql<number>`${filledPlaces}`,
        open: sql<number>`${s.headcount} - ${filledPlaces}`,
        city: s.city,
      })
      .from(s)
      .leftJoin(clients, eq(clients.id, s.clientId))
      .where(and(underfilled, lte(s.startsAt, in48h)))
      .orderBy(asc(s.startsAt)),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(s)
      .where(and(underfilled, lt(s.startsAt, amsterdamMidnightUtc(daysAgoISO(-7, now))))),
  ]);

  const clientIntake = inbox.newClients + inbox.portalRequests;
  const open48hSlots = open48h.reduce((a, s) => a + s.open, 0);

  // Suggested matches for the top 3 most-urgent open shifts (bounded fan-out: 3 × 2 candidates).
  // Parallel — each rankChefsForShift is ~6 serial neon-http round-trips; sequential would
  // triple the latency of a page that AutoRefreshes every 60s (review finding).
  const topMatches: PlannerCockpit["topMatches"] = await Promise.all(
    open48h.slice(0, 3).map(async (shift) => {
      const { matches, keptOut } = await rankChefsForShift(shift.id, { limit: 2 });
      return { shift, matches, keptOut: keptOut.map((c) => c.fullName) };
    }),
  );

  const toQueued = (r: (typeof toConfirmRows)[number], withAge = false): QueuedPlacement => ({
    placementId: r.placementId,
    shiftId: r.shiftId,
    chefName: r.chefName,
    clientName: r.clientName,
    startsAt: r.startsAt,
    roleNeeded: r.roleNeeded,
    ...(withAge && r.proposedAt
      ? { ageHours: Math.floor((now.getTime() - new Date(r.proposedAt).getTime()) / 3_600_000) }
      : {}),
  });

  return {
    intake: {
      chefs: inbox.chefs,
      clients: clientIntake,
      total: inbox.chefs + clientIntake,
    },
    acceptedUnconfirmed: accepted?.n ?? 0,
    proposedPending: proposed?.n ?? 0,
    toConfirm: toConfirmRows.map((r) => toQueued(r)),
    awaitingChef: awaitingRows.map((r) => toQueued(r, true)),
    pendingChangeRequests: changeReqRows,
    open48h,
    open48hSlots,
    open7dCount: open7d?.n ?? 0,
    topMatches,
  };
}

/* ----- PLANNER-2: mini-reporting (deterministic, noise-guarded) ----------- */

function execRows<T>(r: unknown): T[] {
  return Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);
}

/** Self-contained noise guard (baseline 5) — no cross-module dep, so PLANNER-2 lands on main independent of the KPI branch. */
export type IntakeDelta = {
  mode: "arrow" | "plain" | "hidden";
  dir: "up" | "down" | "flat";
  diff: number;
  previous: number;
};
function intakeGuard(current: number, previous: number): IntakeDelta {
  const diff = current - previous;
  const dir = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  const mode = previous >= 5 ? "arrow" : previous > 0 ? "plain" : "hidden";
  return { mode, dir, diff, previous };
}

export type PlannerReport = {
  intakeThis7d: number;
  intakePrev7d: number;
  intakeDelta: IntakeDelta; // this 7d vs prior 7d, noise-guarded (baseline 5)
  fillRate30d: number | null; // realized fill over the last 30 days
  fillFilled: number;
  fillSlots: number;
  medianResponseMin: number | null; // median chef response (proposal events) last 30d
};

export async function getPlannerReport(now: Date = new Date()): Promise<PlannerReport> {
  /** The moment the Dutch day of so many days ago starts. */
  const day = (ago: number) => sql`${amsterdamMidnightUtc(daysAgoISO(ago, now)).toISOString()}::timestamptz`;
  const [intakeRes, fillRes, medRes] = await Promise.all([
    db.execute(sql`
      SELECT
        count(*) FILTER (WHERE created_at >= ${day(7)})::int AS this,
        count(*) FILTER (WHERE created_at < ${day(7)})::int AS prev
      FROM (
        SELECT created_at FROM chef_submissions
        UNION ALL SELECT created_at FROM client_submissions
      ) t
      WHERE created_at >= ${day(14)} AND created_at < ${day(0)}
    `),
    db.execute(sql`
      SELECT coalesce(sum(s.headcount), 0)::int AS slots, coalesce(sum(${filledPlaces}), 0)::int AS filled
      FROM shifts s
      WHERE ${agreedShift} AND s.starts_at >= ${day(30)} AND s.starts_at < ${day(0)}
    `),
    db.execute(sql`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY response_seconds) AS med
      FROM chef_events
      WHERE occurred_at >= ${day(30)} AND occurred_at < ${day(0)}
        AND event_type IN ('proposal_accepted','proposal_rejected')
        AND response_seconds IS NOT NULL
    `),
  ]);

  const intake = execRows<{ this: number; prev: number }>(intakeRes)[0] ?? { this: 0, prev: 0 };
  const fill = execRows<{ slots: number; filled: number }>(fillRes)[0] ?? { slots: 0, filled: 0 };
  const med = execRows<{ med: number | null }>(medRes)[0]?.med ?? null;
  const slots = Number(fill.slots);
  const filled = Number(fill.filled);
  const intakeThis7d = Number(intake.this);
  const intakePrev7d = Number(intake.prev);

  return {
    intakeThis7d,
    intakePrev7d,
    intakeDelta: intakeGuard(intakeThis7d, intakePrev7d),
    fillRate30d: slots > 0 ? filled / slots : null,
    fillFilled: filled,
    fillSlots: slots,
    medianResponseMin: med != null ? Math.round(Number(med) / 60) : null,
  };
}
