/**
 * metrics-history — KPI read-model over chef_metrics_daily / client_metrics_daily
 * (written nightly by workers/metrics-snapshot.ts). The snapshot rows ARE the time
 * axis: a trend is a date-range scan, a window total is a SUM, an average is
 * Σsum/Σcount. Every helper here is deterministic + honest — it only re-shapes
 * already-stored FINAL-hours / raw-count measures, never recomputes or fabricates.
 *
 * The db getters fetch a date window; the pure re-shapers (windowSum / bucketByWeek /
 * weightedAvg / periodDelta) operate on the fetched rows, so trends are unit-testable
 * without a database. periodDelta routes through the shared `noiseGuardedDelta`
 * (dashboard-intel.ts) so a 1→2 blip never renders as a confident ▲100%.
 *
 * Windows end yesterday. The snapshot of a day is written the night after, so a window that
 * includes today always has a day less in it than the one before it.
 */
import { and, asc, eq, gte } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  chefMetricsDaily,
  clientMetricsDaily,
  type ChefMetricsDaily,
  type ClientMetricsDaily,
} from "@/lib/db/schema";
import { noiseGuardedDelta, type NoiseGuardedDelta } from "@/lib/domain/dashboard-intel";
import { addDaysToKey, amsterdamDayKey } from "@/lib/dutch-time";

export type { ChefMetricsDaily, ClientMetricsDaily };

/** Any snapshot row — the re-shapers only need the date key. */
type Dated = { snapshotDate: string };

/** YYYY-MM-DD for `n` days before the Dutch day of `from`. snapshot_date is a date string. */
export function daysAgoISO(n: number, from: Date = new Date()): string {
  return addDaysToKey(amsterdamDayKey(from), -n);
}

/* ----- db getters --------------------------------------------------------- */

export async function getChefDailySeries(chefId: string, days = 56): Promise<ChefMetricsDaily[]> {
  return db
    .select()
    .from(chefMetricsDaily)
    .where(and(eq(chefMetricsDaily.chefId, chefId), gte(chefMetricsDaily.snapshotDate, daysAgoISO(days))))
    .orderBy(asc(chefMetricsDaily.snapshotDate));
}

export async function getClientDailySeries(clientId: string, days = 56): Promise<ClientMetricsDaily[]> {
  return db
    .select()
    .from(clientMetricsDaily)
    .where(and(eq(clientMetricsDaily.clientId, clientId), gte(clientMetricsDaily.snapshotDate, daysAgoISO(days))))
    .orderBy(asc(clientMetricsDaily.snapshotDate));
}

/* ----- pure re-shapers (unit-testable, no DB) ----------------------------- */

/** Σ of `value(row)` over the last `days` full days. */
export function windowSum<T extends Dated>(
  rows: T[],
  value: (r: T) => number,
  days: number,
  today: Date = new Date(),
): number {
  return windowRows(rows, days, 0, today).reduce((acc, r) => acc + value(r), 0);
}

/** The rows of `days` full days, ending yesterday or `skip` days before that. */
function windowRows<T extends Dated>(rows: T[], days: number, skip: number, today: Date): T[] {
  const from = daysAgoISO(skip + days, today);
  const until = daysAgoISO(skip, today);
  return rows.filter((r) => r.snapshotDate >= from && r.snapshotDate < until);
}

/**
 * `buckets` weekly totals oldest→newest, each a 7-day SUM of `value`; the last one ends
 * yesterday. Drives the inline sparklines (KPI-2/3).
 */
export function bucketByWeek<T extends Dated>(
  rows: T[],
  value: (r: T) => number,
  buckets = 8,
  today: Date = new Date(),
): number[] {
  return Array.from({ length: buckets }, (_, i) =>
    windowRows(rows, 7, (buckets - 1 - i) * 7, today).reduce((acc, r) => acc + value(r), 0),
  );
}

/** Σsum/Σcount over the window (or all rows when `days` omitted), or null when no observations. */
export function weightedAvg<T extends Dated>(
  rows: T[],
  sum: (r: T) => number,
  count: (r: T) => number,
  days?: number,
  today: Date = new Date(),
): number | null {
  const inWindow = days == null ? rows : windowRows(rows, days, 0, today);
  let s = 0;
  let c = 0;
  for (const r of inWindow) {
    s += sum(r);
    c += count(r);
  }
  return c > 0 ? s / c : null;
}

/** A weekly trend result: the shared guard + the raw this/prev period totals. */
export type PeriodDelta = NoiseGuardedDelta & { thisPeriod: number; prevPeriod: number };

/**
 * Canonical weekly trend: the last 7 full days vs the 7 days before them, run
 * through the shared noise guard. `thisPeriod`/`prevPeriod` are returned raw so
 * callers can build their own label copy.
 */
export function periodDelta<T extends Dated>(
  rows: T[],
  value: (r: T) => number,
  today: Date = new Date(),
): PeriodDelta {
  const [prevPeriod, thisPeriod] = bucketByWeek(rows, value, 2, today);
  return { ...noiseGuardedDelta(thisPeriod, prevPeriod), thisPeriod, prevPeriod };
}
