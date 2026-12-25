/**
 * Shift-template formatting + preview helpers (PR-KLANT-4).
 *
 * PURE functions — no db, no server-only imports — so both server components
 * and client components (the live preview-before-save) can use them.
 *
 * day_of_week uses Postgres DOW: 0=Sunday … 6=Saturday (matches JS getDay()).
 */
import { addDaysToKey, amsterdamDayKey, formatDutchDay, weekdayOfKey } from "@/lib/dutch-time";

export const DOW_LABELS: Record<number, string> = {
  0: "zondag",
  1: "maandag",
  2: "dinsdag",
  3: "woensdag",
  4: "donderdag",
  5: "vrijdag",
  6: "zaterdag",
};

/** "17:00:00" → "17:00" */
export function shortTime(t: string): string {
  return t.slice(0, 5);
}

/** True when the shift crosses midnight (explicit toggle OR end <= start). */
export function isOvernight(
  startsAtTime: string,
  endsAtTime: string,
  endsNextDay: boolean,
): boolean {
  return endsNextDay || shortTime(endsAtTime) <= shortTime(startsAtTime);
}

/** "17:00 – 01:00 (+1 dag)" or "09:00 – 17:00". */
export function formatTimeRange(
  startsAtTime: string,
  endsAtTime: string,
  endsNextDay: boolean,
): string {
  const overnight = isOvernight(startsAtTime, endsAtTime, endsNextDay);
  return `${shortTime(startsAtTime)} – ${shortTime(endsAtTime)}${overnight ? " (+1 dag)" : ""}`;
}

/** Worked hours across the (possibly overnight) boundary. */
export function durationHours(
  startsAtTime: string,
  endsAtTime: string,
  endsNextDay: boolean,
): number {
  const [sh, sm] = shortTime(startsAtTime).split(":").map(Number);
  const [eh, em] = shortTime(endsAtTime).split(":").map(Number);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (isOvernight(startsAtTime, endsAtTime, endsNextDay)) mins += 24 * 60;
  return Math.round((mins / 60) * 10) / 10;
}

/** "Elke vrijdag · 17:00 – 01:00 (+1 dag)" */
export function formatPattern(t: {
  dayOfWeek: number;
  startsAtTime: string;
  endsAtTime: string;
  endsNextDay: boolean;
}): string {
  return `Elke ${DOW_LABELS[t.dayOfWeek] ?? "dag"} · ${formatTimeRange(t.startsAtTime, t.endsAtTime, t.endsNextDay)}`;
}

/**
 * The calendar dates a template will generate over its horizon, minus
 * exceptions. Display-only — the worker is authoritative (it uses Postgres
 * DOW + AT TIME ZONE).
 */
export function previewDates(
  dayOfWeek: number,
  horizonDays: number,
  exceptionIsoDates: ReadonlySet<string> = new Set(),
  from: Date = new Date(),
): string[] {
  const today = amsterdamDayKey(from);
  return Array.from({ length: horizonDays + 1 }, (_, i) => addDaysToKey(today, i)).filter(
    (day) => weekdayOfKey(day) === dayOfWeek && !exceptionIsoDates.has(day),
  );
}

/** "vrijdag 7 juni" from an ISO date string. */
export function formatIsoDate(iso: string): string {
  return formatDutchDay(iso, { weekday: "long", day: "numeric", month: "long" });
}
