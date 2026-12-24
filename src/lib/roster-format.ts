/**
 * Roster intelligence — PR-1. Pure, deterministic, testable. No DB, no React, no AI.
 *
 * Turns a shift + its placement counts into the control-center's visual language:
 * which day it falls on (Amsterdam-local), how healthy it is, what the next action
 * is, and what data is missing. The roster UI and the "Aandacht nodig" strip render
 * straight off these helpers.
 *
 * Days are Dutch calendar days: see `./dutch-time`.
 */
import {
  addDaysToKey,
  amsterdamDayKey,
  amsterdamMidnightUtc,
  getDutchMonthRange,
  weekdayOfKey,
} from "@/lib/dutch-time";

export {
  addDaysToKey,
  amsterdamDayKey,
  amsterdamMidnightUtc,
  getAmsterdamWeekRange,
  shiftMonthKey,
  type WeekRange,
} from "@/lib/dutch-time";

function toDate(d: Date | string): Date {
  return d instanceof Date ? d : new Date(d);
}

/* ----- month grid --------------------------------------------------------- */

export type MonthGrid = {
  /** `YYYY-MM` of the focused month. */
  monthKey: string;
  /** 42 day keys (6 weeks × 7), Monday-started, spilling into adjacent months. */
  gridDays: string[];
  /** Which grid days belong to the focused month. */
  inMonth: boolean[];
  startUtc: Date;
  endUtc: Date;
};

/** 6×7 Monday-started month grid containing `input` (default: now). */
export function getAmsterdamMonthGrid(input?: string | Date): MonthGrid {
  const firstKey = getDutchMonthRange(input).startKey;
  const monthKey = firstKey.slice(0, 7);
  const gridStart = addDaysToKey(firstKey, -((weekdayOfKey(firstKey) + 6) % 7));
  const gridDays = Array.from({ length: 42 }, (_, i) => addDaysToKey(gridStart, i));
  const inMonth = gridDays.map((k) => k.startsWith(`${monthKey}-`));
  return {
    monthKey,
    gridDays,
    inMonth,
    startUtc: amsterdamMidnightUtc(gridStart),
    endUtc: amsterdamMidnightUtc(addDaysToKey(gridDays[41], 1)),
  };
}

/** Bucket rows by their Amsterdam day key. */
export function bucketShiftsByAmsterdamDay<T extends { startsAt: Date | string }>(
  rows: T[],
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const key = amsterdamDayKey(r.startsAt);
    const arr = map.get(key);
    if (arr) arr.push(r);
    else map.set(key, [r]);
  }
  return map;
}

/* ----- the intelligence: health · next action · warnings · fill ----------- */

export type ShiftHealth =
  | "cancelled"
  | "done"
  | "critical"
  | "empty"
  | "underfilled"
  | "attention"
  | "healthy";

export type FillState =
  | "cancelled"
  | "done"
  | "unknown"
  | "full"
  | "partial"
  | "empty"
  | "emptySoon";

/**
 * Tunable thresholds + labels. These are DEFAULTS — every helper accepts an
 * optional `settings` override so the planned Instellingen page can let each
 * employee fine-tune the cockpit (critical lead-time, wording) without any code
 * change. PR-1 ships the defaults; the settings page just feeds overrides in.
 */
export type RosterSettings = {
  /** A shift this many hours away (or closer) and still under headcount = critical. */
  criticalHours: number;
  /** Next-action wording (Dutch). Override to match how the team talks. */
  labels: {
    cancelled: string;
    done: string;
    checkData: string;
    full: string;
    topUp: string;
    confirm: string;
    awaitReply: string;
    findChef: string;
  };
};

export const DEFAULT_ROSTER_SETTINGS: RosterSettings = {
  criticalHours: 24,
  labels: {
    cancelled: "Geannuleerd",
    done: "Afgerond",
    checkData: "Gegevens checken",
    full: "Vol",
    topUp: "Aanvullen",
    confirm: "Bevestig plaatsing",
    awaitReply: "Wacht op reactie",
    findChef: "Chef zoeken",
  },
};

function resolveSettings(s?: Partial<RosterSettings>): RosterSettings {
  return {
    criticalHours: s?.criticalHours ?? DEFAULT_ROSTER_SETTINGS.criticalHours,
    labels: { ...DEFAULT_ROSTER_SETTINGS.labels, ...s?.labels },
  };
}

export type ShiftIntelInput = {
  startsAt: Date | string;
  endsAt: Date | string;
  status: string;
  headcount: number;
  confirmedCount: number;
  proposedCount?: number;
  acceptedCount?: number;
  location?: string | null;
  city?: string | null;
  hasClient?: boolean;
  /** Per-employee overrides (from the Instellingen page). Defaults applied if omitted. */
  settings?: Partial<RosterSettings>;
  /** Override "now" for testing. */
  now?: Date;
};

function ctx(input: ShiftIntelInput) {
  const now = input.now ?? new Date();
  const { criticalHours } = resolveSettings(input.settings);
  const start = toDate(input.startsAt).getTime();
  const ended = toDate(input.endsAt).getTime() < now.getTime();
  const hasHeadcount = input.headcount > 0;
  const hasLocation = Boolean(input.location || input.city);
  const startsSoon = start - now.getTime() <= criticalHours * 60 * 60 * 1000;
  return { now, ended, hasHeadcount, hasLocation, startsSoon };
}

/** Operational health — the roster's colour language, not raw status. */
export function getShiftHealth(input: ShiftIntelInput): ShiftHealth {
  const { ended, hasHeadcount, hasLocation, startsSoon } = ctx(input);
  if (input.status === "cancelled") return "cancelled";
  if (input.status === "completed" || ended) return "done";
  if (!hasHeadcount) return "attention"; // "Geen bezetting ingesteld" = data gap
  if (input.confirmedCount >= input.headcount) {
    return hasLocation ? "healthy" : "attention";
  }
  if (startsSoon) return "critical";
  if (input.confirmedCount === 0) return "empty";
  return "underfilled";
}

/** The single most useful thing the owner should do next, in Dutch (tunable labels). */
export function getShiftNextAction(input: ShiftIntelInput): string {
  const { ended, hasHeadcount, hasLocation } = ctx(input);
  const L = resolveSettings(input.settings).labels;
  if (input.status === "cancelled") return L.cancelled;
  if (input.status === "completed" || ended) return L.done;
  if (input.hasClient === false || !hasLocation || !hasHeadcount) return L.checkData;
  if (input.confirmedCount >= input.headcount) return L.full;
  if (input.confirmedCount > 0) return L.topUp;
  // nothing confirmed yet
  if ((input.acceptedCount ?? 0) > 0) return L.confirm;
  if ((input.proposedCount ?? 0) > 0) return L.awaitReply;
  return L.findChef;
}

/** Data-quality / risk chips (≤2 shown on a card; full list elsewhere). */
export function getShiftWarnings(input: ShiftIntelInput): string[] {
  const warnings: string[] = [];
  if (input.hasClient === false) warnings.push("Onbekende klant");
  if (!(input.location || input.city)) warnings.push("Locatie ontbreekt");
  if (!(input.headcount > 0)) warnings.push("Geen bezetting ingesteld");
  return warnings;
}

/** Tone for the `confirmed/headcount` fill badge. */
export function getFillState(input: ShiftIntelInput): FillState {
  const { ended, hasHeadcount, startsSoon } = ctx(input);
  if (input.status === "cancelled") return "cancelled";
  if (input.status === "completed" || ended) return "done";
  if (!hasHeadcount) return "unknown";
  if (input.confirmedCount >= input.headcount) return "full";
  if (input.confirmedCount === 0) return startsSoon ? "emptySoon" : "empty";
  return "partial";
}

/** Whether a shift belongs in the "Aandacht nodig" strip. */
export function needsAttention(input: ShiftIntelInput): boolean {
  const health = getShiftHealth(input);
  return (
    health === "critical" ||
    health === "empty" ||
    health === "underfilled" ||
    (health === "attention" && getShiftWarnings(input).length > 0)
  );
}
