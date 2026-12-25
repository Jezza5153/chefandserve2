/**
 * Owner reporting — PR-REPORT-C.
 *
 * The point-in-time KPIs already exist (platform-rollups, leaderboards,
 * planner-report, insights page). What was missing is the TIME dimension: how
 * revenue / margin / fill move week-over-week. This composes that from the
 * existing `client_metrics_daily` snapshot (written nightly by
 * workers/metrics-snapshot.ts) — no new table or worker needed.
 *
 * Aggregates every client's daily row into ONE platform series, bucketed weekly
 * (≈13 weeks) or monthly (12 months). Empty buckets are filled with zeros so the
 * x-axis is continuous (a quiet week reads as a dip, not a gap). The last bucket is the
 * week or month that is still running: `partial`, and never part of a comparison.
 *
 * What the figures mean: report-definitions.ts.
 */
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefMetricsDaily, chefs, clientMetricsDaily, clients, placements, shiftHours, shifts } from "@/lib/db/schema";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import {
  addDaysToKey,
  amsterdamMidnightUtc,
  formatDutchDay,
  getAmsterdamWeekRange,
  getDutchMonthRange,
  isoWeekOfKey,
  shiftMonthKey,
} from "@/lib/dutch-time";
import { nextActor } from "@/lib/hours-labels";

export type TimeBucket = "week" | "month";

export type PlatformSeriesPoint = {
  /** Bucket-start ISO date, e.g. "2026-06-01". */
  key: string;
  /** Short Dutch label, e.g. "wk 23" or "jun". */
  label: string;
  revenueCents: number;
  marginCents: number;
  slots: number;
  filled: number;
  /** filled / slots, or null when the bucket had no demand. */
  fillRate: number | null;
  /** The week or month that is still running: only the days up to yesterday are in it. */
  partial: boolean;
};

export type PlatformTimeSeries = {
  bucket: TimeBucket;
  points: PlatformSeriesPoint[];
  totals: {
    revenueCents: number;
    marginCents: number;
    slots: number;
    filled: number;
    fillRate: number | null;
  };
};

/** First days of the buckets to render, oldest → newest. The last one holds `now`. */
function bucketKeys(bucket: TimeBucket, now: Date): string[] {
  if (bucket === "week") {
    const monday = getAmsterdamWeekRange(now).startKey;
    return Array.from({ length: 13 }, (_, i) => addDaysToKey(monday, (i - 12) * 7));
  }
  const first = getDutchMonthRange(now).startKey;
  return Array.from({ length: 12 }, (_, i) => shiftMonthKey(first, i - 11));
}

function labelFor(bucket: TimeBucket, key: string): string {
  return bucket === "week" ? `wk ${isoWeekOfKey(key)}` : formatDutchDay(key, { month: "short" });
}

/**
 * Platform revenue/margin/fill over time, summed across all klanten.
 */
export async function getPlatformTimeSeries(opts: {
  bucket: TimeBucket;
  now?: Date;
}): Promise<PlatformTimeSeries> {
  const now = opts.now ?? new Date();
  const buckets = bucketKeys(opts.bucket, now);
  const cutoff = buckets[0];
  const truncUnit = opts.bucket === "week" ? "week" : "month";

  const rows = await db
    .select({
      key: sql<string>`to_char(date_trunc(${truncUnit}, ${clientMetricsDaily.snapshotDate}), 'YYYY-MM-DD')`,
      revenue: sql<number>`coalesce(sum(${clientMetricsDaily.spendCents}), 0)`,
      margin: sql<number>`coalesce(sum(${clientMetricsDaily.marginCents}), 0)`,
      filled: sql<number>`coalesce(sum(${clientMetricsDaily.filledSlots}), 0)`,
      slots: sql<number>`coalesce(sum(${clientMetricsDaily.slotsCount}), 0)`,
    })
    .from(clientMetricsDaily)
    .where(gte(clientMetricsDaily.snapshotDate, cutoff))
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  const byKey = new Map<string, (typeof rows)[number]>();
  for (const r of rows) byKey.set(r.key, r);

  const points: PlatformSeriesPoint[] = buckets.map((key) => {
    const r = byKey.get(key);
    const revenueCents = Number(r?.revenue ?? 0);
    const marginCents = Number(r?.margin ?? 0);
    const filled = Number(r?.filled ?? 0);
    const slots = Number(r?.slots ?? 0);
    return {
      key,
      label: labelFor(opts.bucket, key),
      revenueCents,
      marginCents,
      filled,
      slots,
      fillRate: slots > 0 ? filled / slots : null,
      partial: key === buckets.at(-1),
    };
  });

  const totals = points.reduce(
    (acc, p) => ({
      revenueCents: acc.revenueCents + p.revenueCents,
      marginCents: acc.marginCents + p.marginCents,
      slots: acc.slots + p.slots,
      filled: acc.filled + p.filled,
    }),
    { revenueCents: 0, marginCents: 0, slots: 0, filled: 0 },
  );

  return {
    bucket: opts.bucket,
    points,
    totals: {
      ...totals,
      fillRate: totals.slots > 0 ? totals.filled / totals.slots : null,
    },
  };
}

export type EntityRevenue = {
  id: string;
  name: string;
  revenueCents: number;
  marginCents: number;
  /** Short supporting metric, e.g. "84% bezet" or "112 u · 14 diensten". */
  detail: string;
};

/** Revenue + margin per klant over the window (top N by revenue). */
export async function getClientRevenueBreakdown(
  rangeDays: number,
  opts?: { now?: Date; limit?: number },
): Promise<EntityRevenue[]> {
  const cutoff = daysAgoISO(rangeDays, opts?.now);
  const rows = await db
    .select({
      id: clientMetricsDaily.clientId,
      name: clients.companyName,
      revenue: sql<number>`coalesce(sum(${clientMetricsDaily.spendCents}), 0)`,
      margin: sql<number>`coalesce(sum(${clientMetricsDaily.marginCents}), 0)`,
      slots: sql<number>`coalesce(sum(${clientMetricsDaily.slotsCount}), 0)`,
      filled: sql<number>`coalesce(sum(${clientMetricsDaily.filledSlots}), 0)`,
    })
    .from(clientMetricsDaily)
    .innerJoin(clients, eq(clients.id, clientMetricsDaily.clientId))
    .where(gte(clientMetricsDaily.snapshotDate, cutoff))
    .groupBy(clientMetricsDaily.clientId, clients.companyName)
    .orderBy(desc(sql`coalesce(sum(${clientMetricsDaily.spendCents}), 0)`))
    .limit(opts?.limit ?? 20);
  return rows
    .filter((r) => Number(r.revenue) > 0)
    .map((r) => {
      const slots = Number(r.slots);
      const filled = Number(r.filled);
      const fill = slots > 0 ? Math.round((filled / slots) * 100) : null;
      return {
        id: r.id,
        name: r.name,
        revenueCents: Number(r.revenue),
        marginCents: Number(r.margin),
        detail: fill != null ? `${fill}% bezet` : `${filled} plekken`,
      };
    });
}

/** Revenue + margin per chef over the window (top N by revenue). */
export async function getChefRevenueBreakdown(
  rangeDays: number,
  opts?: { now?: Date; limit?: number },
): Promise<EntityRevenue[]> {
  const cutoff = daysAgoISO(rangeDays, opts?.now);
  const rows = await db
    .select({
      id: chefMetricsDaily.chefId,
      name: chefs.fullName,
      revenue: sql<number>`coalesce(sum(${chefMetricsDaily.revenueCents}), 0)`,
      margin: sql<number>`coalesce(sum(${chefMetricsDaily.marginCents}), 0)`,
      minutes: sql<number>`coalesce(sum(${chefMetricsDaily.hoursWorkedMinutes}), 0)`,
      shifts: sql<number>`coalesce(sum(${chefMetricsDaily.completedShifts}), 0)`,
    })
    .from(chefMetricsDaily)
    .innerJoin(chefs, eq(chefs.id, chefMetricsDaily.chefId))
    .where(gte(chefMetricsDaily.snapshotDate, cutoff))
    .groupBy(chefMetricsDaily.chefId, chefs.fullName)
    .orderBy(desc(sql`coalesce(sum(${chefMetricsDaily.revenueCents}), 0)`))
    .limit(opts?.limit ?? 20);
  return rows
    .filter((r) => Number(r.revenue) > 0)
    .map((r) => {
      const hours = Math.round(Number(r.minutes) / 60);
      const shifts = Number(r.shifts);
      return {
        id: r.id,
        name: r.name,
        revenueCents: Number(r.revenue),
        marginCents: Number(r.margin),
        detail: `${hours} u · ${shifts} ${shifts === 1 ? "dienst" : "diensten"}`,
      };
    });
}

/**
 * Noise-guarded swing on a metric — for an anomaly nudge. Compares the last finished week or
 * month to the one before it; null unless the prior one is material (≥ €250) AND the swing
 * is ≥ 30%, so 1→2 never trips a "confident" alert.
 */
export function detectSwing(
  points: PlatformSeriesPoint[],
  metric: "revenueCents" | "marginCents",
): {
  pct: number;
  direction: "up" | "down";
  prevCents: number;
  lastCents: number;
  /** Labels of the two periods, e.g. "wk 50" and "wk 51". */
  prevLabel: string;
  lastLabel: string;
} | null {
  const [prevPoint, lastPoint] = points.filter((p) => !p.partial).slice(-2);
  if (!prevPoint || !lastPoint) return null;
  const last = lastPoint[metric];
  const prev = prevPoint[metric];
  if (prev < 25_000) return null; // immaterial base — don't cry wolf
  const pct = Math.round(((last - prev) / Math.abs(prev)) * 100);
  if (Math.abs(pct) < 30) return null;
  return {
    pct: Math.abs(pct),
    direction: pct >= 0 ? "up" : "down",
    prevCents: prev,
    lastCents: last,
    prevLabel: prevPoint.label,
    lastLabel: lastPoint.label,
  };
}

/* ----- hours that are not money yet, and how fast they become money --------- */

export type UnapprovedHours = {
  rows: number;
  hours: number;
  /** At the client rate, ex VAT. */
  clientCents: number;
  /** Rows per person who has to do something first. */
  waitsFor: { chef: number; client: number; office: number };
};

/** Worked, not approved: every hours row of a finished shift that is not final and not void. */
export async function getUnapprovedHours(now: Date = new Date()): Promise<UnapprovedHours> {
  const rows = await db
    .select({
      status: shiftHours.status,
      rows: sql<number>`count(*)::int`,
      minutes: sql<number>`coalesce(sum(${shiftHours.workedMinutes}), 0)::int`,
      cents: sql<number>`coalesce(sum(round(${shiftHours.workedMinutes}::numeric * ${shiftHours.clientRateCents} / 60)), 0)::int`,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(lt(shifts.endsAt, now))
    .groupBy(shiftHours.status);

  const waitsFor = { chef: 0, client: 0, office: 0 };
  let minutes = 0;
  let clientCents = 0;
  for (const r of rows) {
    const actor = nextActor(r.status);
    if (actor === "none") continue;
    waitsFor[actor === "klant" ? "client" : actor === "admin" ? "office" : "chef"] += r.rows;
    minutes += r.minutes;
    clientCents += r.cents;
  }
  return {
    rows: waitsFor.chef + waitsFor.client + waitsFor.office,
    hours: Math.round(minutes / 60),
    clientCents,
    waitsFor,
  };
}

export type ActivityKpis = {
  /** Submitted → signed by the client, average in hours; null when nobody signed. */
  clientSignHours: number | null;
  /** Signed by the client → approved by the office, average in hours. */
  officeApproveHours: number | null;
  /** Chefs with a completed placement in the last 30 days. */
  workedChefs: number;
  /** Clients a chef worked for in the last 30 days. */
  servedClients: number;
};

const SPEED_WINDOW_DAYS = 90;
const ACTIVITY_WINDOW_DAYS = 30;

/** How quickly hours are signed and approved, and who worked. Whole Dutch days, up to yesterday. */
export async function getActivityKpis(now: Date = new Date()): Promise<ActivityKpis> {
  const today = amsterdamMidnightUtc(daysAgoISO(0, now));
  const since = (days: number) => amsterdamMidnightUtc(daysAgoISO(days, now));
  // Hours that were sent back and submitted again still carry the signature under the old ones.
  const signedAsSubmitted = gte(shiftHours.clientSignedAt, shiftHours.submittedAt);

  const [[signed], [approved], [worked]] = await Promise.all([
    db
      .select({
        hours: sql<string | null>`round(avg(extract(epoch from (${shiftHours.clientSignedAt} - ${shiftHours.submittedAt})) / 3600)::numeric, 1)`,
      })
      .from(shiftHours)
      .where(
        and(
          signedAsSubmitted,
          gte(shiftHours.clientSignedAt, since(SPEED_WINDOW_DAYS)),
          lt(shiftHours.clientSignedAt, today),
        ),
      ),
    db
      .select({
        hours: sql<string | null>`round(avg(extract(epoch from (${shiftHours.adminApprovedAt} - ${shiftHours.clientSignedAt})) / 3600)::numeric, 1)`,
      })
      .from(shiftHours)
      .where(
        and(
          signedAsSubmitted,
          gte(shiftHours.adminApprovedAt, since(SPEED_WINDOW_DAYS)),
          lt(shiftHours.adminApprovedAt, today),
        ),
      ),
    db
      .select({
        chefs: sql<number>`count(distinct ${placements.chefId})::int`,
        clients: sql<number>`count(distinct ${shifts.clientId})::int`,
      })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(
        and(
          eq(placements.status, "completed"),
          gte(shifts.startsAt, since(ACTIVITY_WINDOW_DAYS)),
          lt(shifts.startsAt, today),
        ),
      ),
  ]);
  return {
    clientSignHours: signed?.hours != null ? Number(signed.hours) : null,
    officeApproveHours: approved?.hours != null ? Number(approved.hours) : null,
    workedChefs: worked?.chefs ?? 0,
    servedClients: worked?.clients ?? 0,
  };
}
