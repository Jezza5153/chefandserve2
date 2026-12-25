/**
 * What the Dutch working time law (Arbeidstijdenwet) says about one shift on top of the others
 * of a chef. Pure: no database, real hours in milliseconds, so the nights the clock changes
 * need nothing extra.
 *
 *   rest:         24 hours from the start of any work hold 11 hours of rest in a row. Once in
 *                 7 days that may be 8. So lunch and dinner on one day are fine, as long as the
 *                 night is long enough.
 *   long_day:     at most 12 hours of work between two rests.
 *   long_week:    at most 60 hours of work in a week (Monday to Sunday).
 *   weekly_rest:  36 hours free in a row in 7 days. The law allows another way: 72 hours in 14
 *                 days. So this one is a signal, not a limit.
 *
 * Work is the planned time minus the shortest legal break. Left out: the average over 16 weeks,
 * because the old system still plans shifts this one does not know, and the extra rules for
 * nights.
 */
import { formatDutchDateTime, formatDutchDay, getAmsterdamWeekRange } from "@/lib/dutch-time";

export type Slot = { startsAt: Date; endsAt: Date };

export type WorkingTimeFinding = {
  kind: "rest" | "weekly_rest" | "long_day" | "long_week";
  /** One of the hard limits of the law. */
  overLimit: boolean;
  /** For the office. */
  label: string;
};

type Span = { start: number; end: number };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FULL_REST = 11 * HOUR;
const SHORTEST_REST = 8 * HOUR;
const LONGEST_DAY = 12 * HOUR;
const LONGEST_WEEK = 60 * HOUR;
const WEEKLY_REST = 36 * HOUR;

const SOURCE = "volgens dit systeem";
const length = (s: Span) => s.end - s.start;
const byStart = (a: Span, b: Span) => a.start - b.start;
const at = (ms: number) => formatDutchDateTime(new Date(ms));

function hours(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} uur${rest ? ` en ${rest} min` : ""}`;
}

/** The longest time without work between two moments. `work` is in order of start. */
function longestRest(work: Span[], from: number, to: number): Span {
  let best = { start: from, end: from };
  let free = from;
  for (const next of [...work, { start: to, end: to }]) {
    const until = Math.min(next.start, to);
    if (until - free > length(best)) best = { start: free, end: until };
    free = Math.max(free, next.end);
  }
  return best;
}

/** Every rest that is too short, by the moment it starts, with the 24 hours it was found in. */
function shortRests(work: Span[]): Map<number, { rest: Span; from: number }> {
  const found = new Map<number, { rest: Span; from: number }>();
  for (const { start: from, end } of work) {
    // More than 13 hours in one go leave no full rest in those 24 hours: then the 11 hours after it.
    const to = Math.max(from + DAY, end + FULL_REST);
    // Rest lies between two shifts. One shift alone can only be too long.
    if (work.filter((s) => s.start >= from && s.start < to).length < 2) continue;
    const rest = longestRest(work, from, to);
    const known = found.get(rest.start);
    if (length(rest) < FULL_REST && (!known || length(rest) < length(known.rest))) {
      found.set(rest.start, { rest, from });
    }
  }
  return found;
}

/** Working days: shifts with too little time between them to count as rest belong together. */
function workingDays(work: Span[]): { start: number; hours: number; spans: Span[] }[] {
  const days: Span[][] = [];
  let end = -Infinity;
  for (const s of work) {
    if (s.start - end >= SHORTEST_REST) days.push([]);
    days.at(-1)!.push(s);
    end = Math.max(end, s.end);
  }
  return days.map((spans) => {
    let planned = 0;
    let pause = 0;
    let until = spans[0]!.start;
    for (const s of spans) {
      pause += Math.max(0, s.start - until);
      planned += Math.max(0, s.end - Math.max(s.start, until));
      until = Math.max(until, s.end);
    }
    const legalBreak = planned > 10 * HOUR ? 45 * MINUTE : planned > 5.5 * HOUR ? 30 * MINUTE : 0;
    return { start: spans[0]!.start, hours: planned - Math.max(0, legalBreak - pause), spans };
  });
}

/**
 * What goes wrong when `added` comes on top of `others`. Only problems the new shift is part of.
 * `others`: at least the shifts from eight days before to eight days after.
 */
export function workingTimeFindings(others: Slot[], added: Slot): WorkingTimeFinding[] {
  const span = (s: Slot): Span => ({ start: s.startsAt.getTime(), end: s.endsAt.getTime() });
  const extra = span(added);
  const before = others.map(span).sort(byStart);
  const work = [...before, extra].sort(byStart);
  const findings: WorkingTimeFinding[] = [];

  const known = shortRests(before);
  const rests = [...shortRests(work).values()];
  const caused = rests
    .filter(({ rest }) => known.get(rest.start)?.rest.end !== rest.end)
    .map((r) => ({
      ...r,
      again: rests.some((o) => o !== r && Math.abs(o.rest.start - r.rest.start) < 7 * DAY),
    }));
  const [worst] = caused.sort((a, b) => length(a.rest) - length(b.rest));
  if (worst) {
    const label = `${hours(length(worst.rest))} rust in de 24 uur vanaf ${at(worst.from)}`;
    if (length(worst.rest) < SHORTEST_REST) {
      findings.push({
        kind: "rest",
        overLimit: true,
        label: `heeft maar ${label}, minstens 8 is nodig (${SOURCE}): schuif een tijd of kies een andere chef`,
      });
    } else if (caused.some((r) => r.again)) {
      findings.push({
        kind: "rest",
        overLimit: true,
        label: `heeft maar ${label}. Minder dan 11 uur mag één keer in 7 dagen, dit is de tweede keer (${SOURCE}): schuif een tijd of kies een andere chef`,
      });
    } else {
      findings.push({
        kind: "rest",
        overLimit: false,
        label: `heeft ${label}. Minder dan 11 uur mag één keer in 7 dagen (${SOURCE}): plan er geen tweede bij`,
      });
    }
  }

  const days = workingDays(work);
  const today = days.find((d) => d.spans.includes(extra))!;
  // Without a night between two shifts their hours add up. The lack of rest already says so.
  const noNight = worst !== undefined && length(worst.rest) < SHORTEST_REST && today.spans.length > 1;
  if (today.hours > LONGEST_DAY && !noNight) {
    findings.push({
      kind: "long_day",
      overLimit: true,
      label: `werkt dan ${hours(today.hours)} op één werkdag, hoogstens 12 mag (${SOURCE}): kort de dienst in of kies een andere chef`,
    });
  }

  const { startUtc, endUtc } = getAmsterdamWeekRange(new Date(today.start));
  const inWeek = days.filter((d) => d.start >= startUtc.getTime() && d.start < endUtc.getTime());
  const week = inWeek.reduce((sum, d) => sum + d.hours, 0);
  if (week > LONGEST_WEEK) {
    findings.push({
      kind: "long_week",
      overLimit: true,
      label: `werkt dan ${hours(week)} in de week van ${formatDutchDay(startUtc)}, hoogstens 60 mag (${SOURCE}): kies voor een van de diensten een andere chef`,
    });
  }

  const busy = work.find(({ start }) => {
    const to = start + 7 * DAY;
    return extra.start >= start && extra.start < to && length(longestRest(work, start, to)) < WEEKLY_REST;
  });
  if (busy) {
    findings.push({
      kind: "weekly_rest",
      overLimit: false,
      label: `heeft tussen ${formatDutchDay(new Date(busy.start))} en ${formatDutchDay(new Date(busy.start + 7 * DAY))} nergens 36 uur achter elkaar vrij (${SOURCE}): plan een vrije dag in of kies een andere chef`,
    });
  }
  return findings;
}
