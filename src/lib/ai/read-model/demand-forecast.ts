/**
 * Demand-forecast read-model — the forward, multi-week staffing outlook: "waar kom ik chefs tekort?".
 *
 * Aggregates UPCOMING agreed shifts by ISO-week + role and computes the open slots
 * (headcount − filled places, see report-definitions.ts), surfacing shortfalls like "week 28: 4 sous-chefs tekort" so
 * the office can recruit/steer ahead. These are forward FACTS (real future shifts + their current fill
 * state), not an ML prediction. AVG-safe: only counts per role + week — no chef/client PII.
 */
import { and, gte, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import { shifts } from "@/lib/db/schema";
import { agreedShift, DEFINITIONS, filledPlaces } from "@/lib/domain/report-definitions";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, getAmsterdamWeekRange, isoWeekOfKey } from "@/lib/dutch-time";

const ROLE_LABEL: Record<string, string> = {
  keukenhulp: "keukenhulp",
  bediening: "bediening",
  host: "host",
  runner: "runner",
  commis: "commis",
  chef_de_partie: "chef de partie",
  sous_chef: "sous-chef",
  chef_de_cuisine: "chef de cuisine",
  executive_chef: "executive chef",
  patissier: "patissier",
};
const roleLabel = (r: string): string => ROLE_LABEL[r] ?? r.replace(/_/g, " ");

export type WeekRoleDemand = {
  weekNo: number;
  /** Monday. */
  weekStart: string;
  role: string;
  needed: number;
  filled: number;
  open: number;
  shifts: number;
  /** Set on the running week, which is not a whole one. */
  opmerking?: string;
};

export type DemandForecast = {
  weeks: number;
  from: string;
  to: string;
  rows: WeekRoleDemand[]; // open > 0 only, sorted by week then biggest gap first
  shortfalls: { weekNo: number; role: string; open: number }[];
  totalOpen: number;
  /**
   * How many shifts are planned in the window at all. Without it, totalOpen = 0 is
   * ambiguous: it reads the same whether every shift is staffed or nothing is planned,
   * and the caller then reports an empty agenda as good coverage.
   */
  totalShifts: number;
  uitleg: string;
};

/** The rest of this week and the `weeks` whole weeks after it. */
export async function buildDemandForecast(now: Date, weeks = 6): Promise<DemandForecast> {
  const thisWeek = getAmsterdamWeekRange(now).startKey;
  const nextKey = addDaysToKey(thisWeek, (weeks + 1) * 7);
  const s = alias(shifts, "s"); // the name report-definitions expects

  const upcoming = await db
    .select({ startsAt: s.startsAt, role: s.roleNeeded, headcount: s.headcount, filled: sql<number>`${filledPlaces}` })
    .from(s)
    .where(and(agreedShift, gte(s.startsAt, now), lt(s.startsAt, amsterdamMidnightUtc(nextKey))));

  const agg = new Map<string, WeekRoleDemand>();
  for (const shift of upcoming) {
    const weekStart = getAmsterdamWeekRange(shift.startsAt).startKey;
    const key = `${weekStart}|${shift.role}`;
    let row = agg.get(key);
    if (!row) {
      row = {
        weekNo: isoWeekOfKey(weekStart),
        weekStart,
        role: roleLabel(shift.role),
        needed: 0,
        filled: 0,
        open: 0,
        shifts: 0,
        ...(weekStart === thisWeek ? { opmerking: "deze week, alleen wat nog komt" } : {}),
      };
      agg.set(key, row);
    }
    row.needed += shift.headcount;
    row.filled += shift.filled;
    row.open += shift.headcount - shift.filled;
    row.shifts += 1;
  }

  const rows = [...agg.values()]
    .filter((r) => r.open > 0)
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart) || b.open - a.open);
  return {
    weeks,
    from: amsterdamDayKey(now),
    to: addDaysToKey(nextKey, -1),
    rows,
    shortfalls: rows.map(({ weekNo, role, open }) => ({ weekNo, role, open })),
    totalOpen: rows.reduce((sum, r) => sum + r.open, 0),
    totalShifts: upcoming.length,
    uitleg: DEFINITIONS.filled,
  };
}
