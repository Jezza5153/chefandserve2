/**
 * Dutch time: the one place between a moment and the clock in the Netherlands.
 *
 * The database stores moments. People type and read Dutch time, but the servers run in UTC and
 * a browser can stand in any zone. So: read a typed time with `parseDutchDateTime`, show a
 * moment with `formatDutch…`, and take the edges of a day, week, month or year from here.
 *
 * A "day key" is a calendar day as text, "2027-03-28". Day keys sort and compare as text.
 * No imports, so a client component can use it too. In SQL the same day is
 * `(column AT TIME ZONE 'Europe/Amsterdam')::date`.
 */

const ZONE = "Europe/Amsterdam";
const DAY_MS = 24 * 60 * 60 * 1000;

type Moment = Date | string;

function toDate(d: Moment): Date {
  return d instanceof Date ? d : new Date(d);
}

const two = (n: number) => String(n).padStart(2, "0");

// en-CA writes a date as YYYY-MM-DD.
const DAY_KEY = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The day key of the Dutch calendar day this moment falls on. */
export function amsterdamDayKey(d: Moment): string {
  return DAY_KEY.format(toDate(d));
}

const CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Dutch clock minus UTC at a given moment, in ms. */
function offsetMs(ms: number): number {
  const m: Record<string, string> = {};
  for (const part of CLOCK.formatToParts(ms)) m[part.type] = part.value;
  return Date.UTC(+m.year, +m.month - 1, +m.day, +m.hour, +m.minute, +m.second) - Math.floor(ms / 1000) * 1000;
}

/* ----- typed time → moment, and back into the form ------------------------ */

/**
 * The moment somebody typed in a form: a date field and a time field ("2027-03-28", "17:00"),
 * or one datetime-local value ("2027-03-28T17:00"). Null when it is not a real date and time.
 *
 * In the night the clock goes forward, 02:00 to 03:00 does not exist: 02:30 moves forward to
 * 03:30. In the night it goes back, that hour comes twice: 02:30 is the first one.
 */
export function parseDutchDateTime(date: string, time?: string): Date | null {
  const typed = (time === undefined ? date : `${date.trim()}T${time.trim()}`).trim();
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(typed);
  if (!m) return null;
  const clock = Date.parse(`${m[1]}T${m[2]}:${m[3] ?? "00"}Z`);
  // 30 February is read as 2 March.
  if (Number.isNaN(clock) || new Date(clock).toISOString().slice(0, 10) !== m[1]) return null;

  const before = offsetMs(clock - DAY_MS);
  const after = offsetMs(clock + DAY_MS);
  const early = clock - before;
  const late = clock - after;
  // Near a clock change only one of the two reads back as what was typed. When both do, the
  // hour comes twice; when neither does, it is skipped. `early` is the answer in both cases.
  const onlyLate = offsetMs(early) !== before && offsetMs(late) === after;
  return new Date(onlyLate ? late : early);
}

/** A moment as the value of a datetime-local field: "2027-03-28T17:00". */
export function dutchInputValue(d: Moment): string {
  return `${amsterdamDayKey(d)}T${formatDutchTime(d)}`;
}

/**
 * What a form says next to a typed time that the clock skips, in the night it goes forward.
 * Null for a time that exists, and for text that is no date and time at all.
 */
export function skippedTimeMessage(date: string, time?: string): string | null {
  const at = parseDutchDateTime(date, time);
  const typed = (time ?? date.trim().slice(11)).trim().slice(0, 5);
  if (!at || formatDutchTime(at) === typed) return null;
  const night = formatDutchDay(at, { day: "numeric", month: "long" });
  return `${typed} bestaat niet op ${night}: om 02:00 gaat de klok een uur vooruit. Kies een tijd vóór 02:00 of vanaf 03:00.`;
}

/* ----- moment → what a person reads --------------------------------------- */

/** "za 12 jun", or with other options "zaterdag 12 juni 2027". Takes a day key too. */
export function formatDutchDay(
  d: Moment,
  options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" },
  locale = "nl-NL",
): string {
  return toDate(d).toLocaleDateString(locale, { ...options, timeZone: ZONE });
}

/** "17:00" */
export function formatDutchTime(d: Moment, locale = "nl-NL"): string {
  return toDate(d).toLocaleTimeString(locale, {
    timeZone: ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/** "za 12 jun, 17:00" */
export function formatDutchDateTime(d: Moment, options?: Intl.DateTimeFormatOptions, locale?: string): string {
  return `${formatDutchDay(d, options, locale)}, ${formatDutchTime(d, locale)}`;
}

/** "12-6-2027, 17:00:05", for a log. */
export function formatDutchStamp(d: Moment, locale = "nl-NL"): string {
  return toDate(d).toLocaleString(locale, { timeZone: ZONE });
}

/** "za 12 jun · 17:00–01:00". From 24 hours on, the end gets its own day. */
export function formatDutchRange(
  start: Moment,
  end: Moment,
  options?: Intl.DateTimeFormatOptions,
  locale?: string,
): string {
  if (toDate(end).getTime() - toDate(start).getTime() >= DAY_MS) {
    return `${formatDutchDateTime(start, options, locale)} – ${formatDutchDateTime(end, options, locale)}`;
  }
  return `${formatDutchDay(start, options, locale)} · ${formatDutchTime(start, locale)}–${formatDutchTime(end, locale)}`;
}

/* ----- calendar days ------------------------------------------------------- */

/** Add `n` calendar days to a day key. */
export function addDaysToKey(dayKey: string, n: number): string {
  const [y, mo, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

/** Calendar days from one day key to another; negative when `to` is earlier. */
export function daysBetweenKeys(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS;
}

/** 0=Sun … 6=Sat of a day key. */
export function weekdayOfKey(dayKey: string): number {
  return new Date(`${dayKey}T12:00:00Z`).getUTCDay();
}

/** ISO week number of a day key. 1 January can fall in week 52 or 53 of the year before. */
export function isoWeekOfKey(dayKey: string): number {
  const thursday = addDaysToKey(dayKey, 3 - ((weekdayOfKey(dayKey) + 6) % 7));
  const firstOfYear = Date.parse(`${thursday.slice(0, 4)}-01-01`);
  return 1 + Math.floor((Date.parse(thursday) - firstOfYear) / DAY_MS / 7);
}

/** `YYYY-MM` ± n months, as the key of the first day of that month. */
export function shiftMonthKey(monthKey: string, n: number): string {
  const [y, mo] = monthKey.split("-").map(Number);
  const total = y * 12 + (mo - 1) + n;
  return `${Math.floor(total / 12)}-${two((total % 12) + 1)}-01`;
}

/**
 * The Dutch calendar day of a moment, the way a column for a day without a time holds it
 * (`chef_availability.date`, the dates of an invoice): midnight UTC of that day. Read such a
 * column back with `toISOString().slice(0, 10)` or `formatDutchDay`, never as a moment.
 */
export function amsterdamCalendarDayUTC(d: Moment): Date {
  return new Date(amsterdamDayKey(d));
}

/* ----- edges of a day, week, month, year ----------------------------------- */

/** The moment a Dutch calendar day starts. A day from an address bar can be 30 February: 2 March. */
export function amsterdamMidnightUtc(dayKey: string): Date {
  return parseDutchDateTime(addDaysToKey(dayKey, 0), "00:00")!;
}

export type DutchPeriod = {
  /** First day. */
  startKey: string;
  /** Last day, still inside the period. */
  endKey: string;
  /** Moment the period starts (inclusive query bound). */
  startUtc: Date;
  /** Moment the next period starts (exclusive query bound). */
  endUtc: Date;
};

export type WeekRange = DutchPeriod & {
  /** 7 day keys, Monday → Sunday. */
  days: string[];
};

/** A day key stays itself; a moment becomes the Dutch day it falls on; default: today. */
function keyOf(input?: Moment): string {
  return typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input)
    ? input
    : amsterdamDayKey(input ? toDate(input) : new Date());
}

function period(startKey: string, nextKey: string): DutchPeriod {
  return {
    startKey,
    endKey: addDaysToKey(nextKey, -1),
    startUtc: amsterdamMidnightUtc(startKey),
    endUtc: amsterdamMidnightUtc(nextKey),
  };
}

/** From the first day through the last, both inside the period. */
export function getDutchPeriod(firstKey: string, lastKey: string): DutchPeriod {
  return period(firstKey, addDaysToKey(lastKey, 1));
}

/** The Dutch day containing `input`. 23 or 25 hours long when the clock changes. */
export function getDutchDayRange(input?: Moment): DutchPeriod {
  const key = keyOf(input);
  return period(key, addDaysToKey(key, 1));
}

/** The Dutch week containing `input`, from Monday. */
export function getAmsterdamWeekRange(input?: Moment): WeekRange {
  const key = keyOf(input);
  const monday = addDaysToKey(key, -((weekdayOfKey(key) + 6) % 7)); // Sun(0)→6, Mon(1)→0 …
  return {
    ...period(monday, addDaysToKey(monday, 7)),
    days: Array.from({ length: 7 }, (_, i) => addDaysToKey(monday, i)),
  };
}

/** The Dutch calendar month containing `input`. */
export function getDutchMonthRange(input?: Moment): DutchPeriod {
  const month = keyOf(input).slice(0, 7);
  return period(`${month}-01`, shiftMonthKey(month, 1));
}

/** The Dutch calendar year containing `input`. */
export function getDutchYearRange(input?: Moment): DutchPeriod {
  const year = Number(keyOf(input).slice(0, 4));
  return period(`${year}-01-01`, `${year + 1}-01-01`);
}
