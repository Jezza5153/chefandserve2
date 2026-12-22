/**
 * KPI baselines (docs/METRICS.md gaps #1, #2, #6) — the three forward/operational
 * numbers a staffing agency steers on, computed in ONE place so the insights page and
 * the AI report tool can never disagree.
 *
 * Honest at beta scale: with 8 chefs the VALUES are thin — the point is starting the
 * habit and the definitions now, so the numbers are trusted by the time they matter.
 *
 *  - timeToFill: shifts.created_at → placements.confirmed_at (median + p90, days
 *    window), once per confirmed placement. Backfillable — both timestamps have always
 *    been stored.
 *  - forwardFill: the shared definition of filled (report-definitions.ts) over UPCOMING
 *    shifts in the window.
 *  - bookedRevenue: agreed work — upcoming shifts × headcount × client rate × duration,
 *    places without a chef included. Says "what is coming", where every other money
 *    number says "what happened".
 *
 * Seven days ahead is what is left of today and the six Dutch days after it.
 */
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import { agreedShift, filledPlaces } from "@/lib/domain/report-definitions";
import { amsterdamMidnightUtc } from "@/lib/dutch-time";

const rowsOf = (r: unknown) =>
  (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

export type KpiBaselines = {
  timeToFill: { medianHours: number | null; p90Hours: number | null; confirmedCount: number; windowDays: number };
  forwardFill: { slots: number; filled: number; pct: number | null; windowDays: number };
  bookedRevenue: { cents: number; shifts: number; missingRate: number; windowDays: number };
};

export async function getKpiBaselines(opts?: {
  timeToFillWindowDays?: number;
  forwardWindowDays?: number;
  bookedWindowDays?: number;
  now?: Date;
}): Promise<KpiBaselines> {
  const now = opts?.now ?? new Date();
  const ttfDays = opts?.timeToFillWindowDays ?? 90;
  const fwdDays = opts?.forwardWindowDays ?? 7;
  const bookDays = opts?.bookedWindowDays ?? 30;
  const at = (daysAgo: number) => amsterdamMidnightUtc(daysAgoISO(daysAgo, now)).toISOString();
  const upcoming = (days: number) =>
    sql`${agreedShift} AND s.starts_at >= ${now.toISOString()}::timestamptz AND s.starts_at < ${at(-days)}::timestamptz`;

  const [ttfRes, fillRes, bookRes] = await Promise.all([
    // Time-to-fill: per placement confirmed in the last full days.
    db.execute(sql`
      select
        percentile_cont(0.5) within group (order by extract(epoch from p.confirmed_at - s.created_at)) as median_s,
        percentile_cont(0.9) within group (order by extract(epoch from p.confirmed_at - s.created_at)) as p90_s,
        count(*)::int as n
      from placements p
      join shifts s on s.id = p.shift_id
      where p.confirmed_at is not null
        and p.confirmed_at >= ${at(ttfDays)}::timestamptz
        and p.confirmed_at < ${at(0)}::timestamptz
        and p.confirmed_at > s.created_at
    `),
    db.execute(sql`
      select
        coalesce(sum(s.headcount), 0)::int as slots,
        coalesce(sum(${filledPlaces}), 0)::int as filled
      from shifts s
      where ${upcoming(fwdDays)}
    `),
    db.execute(sql`
      select
        coalesce(sum(
          case when s.client_rate_cents is not null
            then round(s.client_rate_cents * s.headcount * greatest(0, extract(epoch from s.ends_at - s.starts_at)) / 3600.0)
            else 0 end
        ), 0)::bigint as cents,
        count(*)::int as shifts,
        count(*) filter (where s.client_rate_cents is null)::int as missing_rate
      from shifts s
      where ${upcoming(bookDays)}
    `),
  ]);

  const ttf = rowsOf(ttfRes)[0] ?? {};
  const fill = rowsOf(fillRes)[0] ?? {};
  const book = rowsOf(bookRes)[0] ?? {};

  const toHours = (secs: unknown): number | null =>
    secs == null ? null : Math.round((Number(secs) / 3600) * 10) / 10;
  const slots = Number(fill.slots ?? 0);
  const filled = Number(fill.filled ?? 0);

  return {
    timeToFill: {
      medianHours: toHours(ttf.median_s),
      p90Hours: toHours(ttf.p90_s),
      confirmedCount: Number(ttf.n ?? 0),
      windowDays: ttfDays,
    },
    forwardFill: {
      slots,
      filled,
      pct: slots > 0 ? Math.round((filled / slots) * 100) : null,
      windowDays: fwdDays,
    },
    bookedRevenue: {
      cents: Number(book.cents ?? 0),
      shifts: Number(book.shifts ?? 0),
      missingRate: Number(book.missing_rate ?? 0),
      windowDays: bookDays,
    },
  };
}
