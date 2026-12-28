/**
 * platform-rollups — KPI-5. Owner-wide money + fill rollups. Money comes from the KPI
 * snapshot (FINAL hours only); fill-by-role/segment from the LIVE shifts/placements over
 * realized shifts. Deterministic + honest.
 *
 * Every window is made of whole Dutch days and ends yesterday, the last day the nightly
 * snapshot knows. What each figure means: report-definitions.ts.
 *
 * The capacity "utilization" is explicitly an ESTIMATE: we have no positive availability
 * data (chef_availability stores blocked dates, not capacity), so utilization is computed
 * against a SURFACED assumption (hours/chef/week) and the UI must show that assumption —
 * never present it as a measured fact.
 */
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import { agreedShift, filledPlaces } from "@/lib/domain/report-definitions";
import { amsterdamMidnightUtc, getDutchYearRange } from "@/lib/dutch-time";

const ASSUMED_HOURS_PER_CHEF_PER_WEEK = 32; // surfaced assumption for the capacity estimate
const FILL_WINDOW_DAYS = 30;

function rows<T>(r: unknown): T[] {
  return Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);
}

export type MoneyWindow = { revenueCents: number; loonCostCents: number; marginCents: number };
export type FillBreakdown = { key: string; slots: number; filled: number; rate: number | null };
export type PlatformRollups = {
  /** The last 7 days, not the calendar week. */
  week: MoneyWindow;
  /** The last 30 days, not the calendar month. */
  month: MoneyWindow;
  /** Since 1 January. */
  ytd: MoneyWindow;
  fillWindowDays: number;
  fillByRole: FillBreakdown[];
  fillBySegment: FillBreakdown[];
  overallFill: FillBreakdown;
  /** Cancelled shifts in the same window; they are not part of the fill figures. */
  cancelledShifts: number;
  noShows: number;
  /** Chefs with approved hours in the window: who did not work is not in here. */
  activeChefs: number;
  workedHours: number;
  capacity: { assumedHoursPerChefPerWeek: number; utilizationPct: number | null };
};

function fill(slots: number, filled: number, key = ""): FillBreakdown {
  return { key, slots, filled, rate: slots > 0 ? filled / slots : null };
}

/**
 * No-shows on shifts that start in [from, to), for one chef, one client or everybody. The office
 * reports one as a cancelled placement plus an event with the reason. The event stays when the
 * chef is put back on the shift, so the placement has to be cancelled still.
 */
export async function countNoShows(from: Date, to: Date, chefId?: string, clientId?: string): Promise<number> {
  const res = await db.execute(sql`
    SELECT count(*)::int AS n
    FROM placements p JOIN shifts s ON s.id = p.shift_id
    WHERE s.starts_at >= ${from.toISOString()}::timestamptz AND s.starts_at < ${to.toISOString()}::timestamptz
      ${chefId ? sql`AND p.chef_id = ${chefId}` : sql``}
      ${clientId ? sql`AND s.client_id = ${clientId}` : sql``}
      AND (p.status = 'no_show' OR (p.status = 'cancelled' AND EXISTS (
        SELECT 1 FROM chef_events e
        WHERE e.chef_id = p.chef_id AND e.entity_type = 'placement' AND e.entity_id = p.id
          AND e.event_type = 'shift_cancelled_by_chef' AND e.payload->>'reason' = 'no_show'
      )))
  `);
  return Number(rows<{ n: number }>(res)[0]?.n ?? 0);
}

export async function getPlatformRollups(now: Date = new Date()): Promise<PlatformRollups> {
  const today = daysAgoISO(0, now);
  const from7 = daysAgoISO(7, now);
  const from30 = daysAgoISO(FILL_WINDOW_DAYS, now);
  const newYear = getDutchYearRange(now).startKey;
  const start = amsterdamMidnightUtc(from30);
  const end = amsterdamMidnightUtc(today);
  const inWindow = sql`s.starts_at >= ${start.toISOString()}::timestamptz AND s.starts_at < ${end.toISOString()}::timestamptz`;

  const [moneyRes, roleRes, segRes, supplyRes, cancelledRes, noShows] = await Promise.all([
    db.execute(sql`
      SELECT
        coalesce(sum(revenue_cents) filter (where snapshot_date >= ${from7}::date),0)::bigint   AS rev_w,
        coalesce(sum(pay_cents)     filter (where snapshot_date >= ${from7}::date),0)::bigint   AS pay_w,
        coalesce(sum(revenue_cents) filter (where snapshot_date >= ${from30}::date),0)::bigint  AS rev_m,
        coalesce(sum(pay_cents)     filter (where snapshot_date >= ${from30}::date),0)::bigint  AS pay_m,
        coalesce(sum(revenue_cents) filter (where snapshot_date >= ${newYear}::date),0)::bigint AS rev_y,
        coalesce(sum(pay_cents)     filter (where snapshot_date >= ${newYear}::date),0)::bigint AS pay_y
      FROM chef_metrics_daily
      WHERE snapshot_date >= least(${newYear}::date, ${from30}::date) AND snapshot_date < ${today}::date
    `),
    db.execute(sql`
      SELECT s.role_needed AS key, sum(s.headcount)::int AS slots, sum(${filledPlaces})::int AS filled
      FROM shifts s WHERE ${agreedShift} AND ${inWindow}
      GROUP BY s.role_needed ORDER BY slots DESC
    `),
    db.execute(sql`
      SELECT coalesce(s.segment::text, 'onbekend') AS key, sum(s.headcount)::int AS slots, sum(${filledPlaces})::int AS filled
      FROM shifts s WHERE ${agreedShift} AND ${inWindow}
      GROUP BY s.segment ORDER BY slots DESC
    `),
    db.execute(sql`
      SELECT count(distinct chef_id)::int AS chefs, coalesce(sum(hours_worked_minutes),0)::int AS minutes
      FROM chef_metrics_daily
      WHERE snapshot_date >= ${from30}::date AND snapshot_date < ${today}::date AND hours_worked_minutes > 0
    `),
    db.execute(sql`SELECT count(*)::int AS n FROM shifts s WHERE s.status = 'cancelled' AND ${inWindow}`),
    countNoShows(start, end),
  ]);

  const m = rows<Record<string, string>>(moneyRes)[0] ?? {};
  const mw = (rev: string, pay: string): MoneyWindow => {
    const r = Number(rev ?? 0);
    const p = Number(pay ?? 0);
    return { revenueCents: r, loonCostCents: p, marginCents: r - p };
  };

  const fillByRole = rows<{ key: string; slots: number; filled: number }>(roleRes).map((r) =>
    fill(Number(r.slots), Number(r.filled), r.key),
  );
  const fillBySegment = rows<{ key: string; slots: number; filled: number }>(segRes).map((r) =>
    fill(Number(r.slots), Number(r.filled), r.key),
  );
  const totalSlots = fillByRole.reduce((a, r) => a + r.slots, 0);
  const totalFilled = fillByRole.reduce((a, r) => a + r.filled, 0);

  const supply = rows<{ chefs: number; minutes: number }>(supplyRes)[0] ?? { chefs: 0, minutes: 0 };
  const activeChefs = Number(supply.chefs);
  const workedHours = Math.round(Number(supply.minutes) / 60);
  const assumedCapacity = activeChefs * ASSUMED_HOURS_PER_CHEF_PER_WEEK * (FILL_WINDOW_DAYS / 7);

  return {
    week: mw(m.rev_w, m.pay_w),
    month: mw(m.rev_m, m.pay_m),
    ytd: mw(m.rev_y, m.pay_y),
    fillWindowDays: FILL_WINDOW_DAYS,
    fillByRole,
    fillBySegment,
    overallFill: fill(totalSlots, totalFilled),
    cancelledShifts: Number(rows<{ n: number }>(cancelledRes)[0]?.n ?? 0),
    noShows,
    activeChefs,
    workedHours,
    capacity: {
      assumedHoursPerChefPerWeek: ASSUMED_HOURS_PER_CHEF_PER_WEEK,
      utilizationPct: assumedCapacity > 0 ? Math.round((workedHours / assumedCapacity) * 100) : null,
    },
  };
}
