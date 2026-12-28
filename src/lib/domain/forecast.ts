/**
 * forecast — KPI-5, DARK-LAUNCHED behind KPI_FORECAST_ENABLED (default off).
 *
 * NOT a statistical model — a deterministic, labelled PROJECTION from current state:
 *  - understaffingByRole: open places (asked − filled, see report-definitions.ts) on
 *    agreed shifts in the next 48h. Plain counting of the live roster.
 *  - churnRiskCount: chefs who worked in the last 120d but have now been idle > 30d, as
 *    far as this system knows: work planned in the old system is not in here.
 * The UI must label this a projection ("op basis van het huidige rooster"), never a
 * prediction. forecastEnabled() gates rendering; the page stays correct when off.
 */
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import { agreedShift, filledPlaces } from "@/lib/domain/report-definitions";
import { env } from "@/lib/env";

export function forecastEnabled(): boolean {
  return env.KPI_FORECAST_ENABLED === "true";
}

function rows<T>(r: unknown): T[] {
  return Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);
}

export type Understaffing = { role: string; needed: number };
export type Forecast = {
  windowHours: number;
  understaffingByRole: Understaffing[];
  totalOpenSlots: number;
  churnRiskCount: number;
};

export async function getForecast(now: Date = new Date()): Promise<Forecast> {
  const [openRes, churnRes] = await Promise.all([
    db.execute(sql`
      SELECT s.role_needed AS role, sum(s.headcount - ${filledPlaces})::int AS needed
      FROM shifts s
      WHERE ${agreedShift}
        AND s.starts_at > ${now.toISOString()}::timestamptz
        AND s.starts_at <= ${now.toISOString()}::timestamptz + interval '48 hours'
      GROUP BY s.role_needed HAVING sum(s.headcount - ${filledPlaces}) > 0 ORDER BY needed DESC
    `),
    db.execute(sql`
      SELECT count(*)::int AS n FROM (
        SELECT chef_id, max(snapshot_date) AS last_worked
        FROM chef_metrics_daily
        WHERE snapshot_date >= ${daysAgoISO(120, now)}::date AND (hours_worked_minutes > 0 OR completed_shifts > 0)
        GROUP BY chef_id
      ) t WHERE last_worked < ${daysAgoISO(30, now)}::date
    `),
  ]);

  const understaffingByRole = rows<{ role: string; needed: number }>(openRes).map((r) => ({
    role: r.role,
    needed: Number(r.needed),
  }));
  const churn = rows<{ n: number }>(churnRes)[0];
  return {
    windowHours: 48,
    understaffingByRole,
    totalOpenSlots: understaffingByRole.reduce((a, r) => a + r.needed, 0),
    churnRiskCount: Number(churn?.n ?? 0),
  };
}
