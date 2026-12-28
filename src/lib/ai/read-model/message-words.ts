/**
 * Which days, hours and numbers a few words of a message name, in Dutch or English. With this our
 * own code checks what the language model made of those words. What can mean two things names
 * nothing: "volgende vrijdag" is not a day, "volgende week vrijdag" is.
 *
 * All words come in small letters, with one space between them and "-" for every dash.
 */
import { addDaysToKey, daysBetweenKeys, weekdayOfKey } from "@/lib/dutch-time";

/** `sure`: it is written there. Otherwise it was worked out. */
export type Named<T> = { value: T; sure: boolean };

/* ----- days ------------------------------------------------------------------- */

/** Sunday first, like `weekdayOfKey`. */
const WEEKDAYS = [
  "zo(?:ndag)?|sun(?:day)?",
  "ma(?:andag)?|mon(?:day)?",
  "di(?:nsdag)?|tue(?:sday)?",
  "wo(?:ensdag)?|wed(?:nesday)?",
  "do(?:nderdag)?|thu(?:rsday)?",
  "vr(?:ijdag)?|fri(?:day)?",
  "za(?:terdag)?|sat(?:urday)?",
];
const PART_OF_DAY = "(?:avond|middag|ochtend|morgen|nacht)?";
const WEEKDAY = `(?:${WEEKDAYS.join("|")})${PART_OF_DAY}`;
const weekdayOf = (word: string) => WEEKDAYS.findIndex((names) => new RegExp(`^(?:${names})${PART_OF_DAY}$`).test(word));

const MONTHS = [
  "jan(?:uari|uary)?",
  "feb(?:ruari|ruary)?",
  "maart|mrt|mar(?:ch)?",
  "apr(?:il)?",
  "mei|may",
  "jun[ie]?",
  "jul[iy]?",
  "aug(?:ustus|ust)?",
  "sep(?:t|tember)?",
  "o[kc]t(?:ober)?",
  "nov(?:ember)?",
  "dec(?:ember)?",
];
const MONTH = `(?:${MONTHS.join("|")})`;
const monthOf = (word: string) => MONTHS.findIndex((names) => new RegExp(`^(?:${names})$`).test(word)) + 1;

/** "8", "08" or "8e", but not the 8 of "18:00" or "8.30". */
const NUMBER = "(?<![\\d:./])(0?[1-9]|[12]\\d|3[01])(?:e|ste|de|st|nd|rd|th)?(?![\\d:a-z]|[./]\\d)";
/** What can come after a day. "2 koks" and "10 uur" are no days. */
const AFTER_DAY = "(?= ?(?:[,&+(-]|$|(?:en|and|of|tot|to|through|van|from|om|at|20\\d\\d)\\b|t/m))";
/** "vrijdag 10 tot 18" and "vrijdag 15-23 uur" are hours, "de 15e tot 17e" is not. */
const NO_HOURS = "(?! ?(?:tot|to|until|-) ?\\d{1,2}(?![\\d/]|e|de|ste))";
/** What can stand between the number of a day and the next word. */
const REST_OF_DATE = `(?: ${MONTH}(?![a-z])\\.?)?(?: 20\\d\\d)?`;
/** Between the first and the last of a row of days. */
const THROUGH = new RegExp(`^${REST_OF_DATE} ?(?:-|t/m|tot en met|tot|through|until|to) ?(?:(?:${WEEKDAY}|de|the)[.,]? )*$`);

/** The day key, or null when that day does not exist. */
function dayKey(year: number, month: number, day: number): string | null {
  const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && addDaysToKey(key, 0) === key ? key : null;
}

/** A day without a year is the next one. Only a day of the past month is behind us, not a year ahead. */
function withoutYear(month: number, day: number, from: string): string | null {
  const year = Number(from.slice(0, 4));
  const [before, now, next] = [year - 1, year, year + 1].map((y) => dayKey(y, month, day));
  if (before && daysBetweenKeys(before, from) <= 31) return before;
  return now && daysBetweenKeys(now, from) > 31 ? next : now;
}

/** A day, and where in the words it stands. */
type Place = { day: string | null; start: number; end: number };
const place = (m: RegExpExecArray, day: string | null, from = 0): Place => ({
  day,
  start: from + m.index,
  end: from + m.index + m[0].length,
});
const all = (pattern: string, words: string) => [...words.matchAll(new RegExp(pattern, "g"))];

/** Days that are written as a day and a month. */
function writtenDays(words: string, from: string): Place[] {
  const months = all(`(?<![a-z])${MONTH}(?![a-z])`, words);
  const toKey = (month: string, number: string, rest: string) => {
    const year = /^.*?(?<!\d)(20[2-4]\d)(?!\d)/.exec(rest)?.[1];
    return year ? dayKey(+year, monthOf(month), +number) : withoutYear(monthOf(month), +number, from);
  };
  if (months.length > 0) {
    let begin = 0;
    const days = months.flatMap((month) => {
      const part = words.slice(begin, month.index);
      const found = all(NUMBER + AFTER_DAY, part).map((m) => place(m, toKey(month[0], m[1], words.slice(month.index)), begin));
      begin = month.index + month[0].length;
      return found;
    });
    if (days.length > 0) return days;
    // "January 8th"
    const [month] = months;
    const behind = month.index + month[0].length;
    const first = new RegExp(`^\\.? ${NUMBER}${AFTER_DAY}`).exec(words.slice(behind));
    if (!first) return [];
    return [{ day: toKey(month[0], first[1], words.slice(behind)), start: month.index, end: behind + first[0].length }];
  }
  const iso = all("(?<!\\d)(20\\d\\d)-(\\d\\d)-(\\d\\d)(?!\\d)", words);
  if (iso.length > 0) return iso.map((m) => place(m, dayKey(+m[1], +m[2], +m[3])));
  return all("(?<![\\d:./-])(\\d{1,2})([-/.])(\\d{1,2})(?:\\2(20\\d\\d|\\d\\d))?(?![\\d:]| ?(?:uur|u|h)\\b)", words).map((m) => {
    const year = m[4]?.length === 2 ? 2000 + Number(m[4]) : Number(m[4]);
    return place(m, year ? dayKey(year, +m[3], +m[1]) : withoutYear(+m[3], +m[1], from));
  });
}

/** Days that follow from the day the message was written. */
function countedDays(words: string, from: string): Place[] {
  if (/\b(?:elke|iedere|alle|every|each|vorige|afgelopen|last)\b/.test(words)) return [];
  // "de 8e", "vrijdag 8": the next day with that number.
  const numbers = all(`(?<=(?<![a-z])(?:${WEEKDAY}[.,]? (?:de |the )?|(?:de|the) ))${NUMBER}${NO_HOURS}${AFTER_DAY}`, words);
  if (numbers.length > 0) {
    const days = Array.from({ length: 62 }, (_, i) => addDaysToKey(from, i));
    return numbers.map((m) => place(m, days.find((day) => Number(day.slice(8)) === Number(m[1])) ?? null));
  }
  const today = weekdayOfKey(from);
  const weekdays = all(`(?<![a-z])${WEEKDAY}(?![a-z])`, words);
  if (weekdays.length > 0) {
    if (/\b(?:volgende|next) week\b/.test(words)) {
      const monday = addDaysToKey(from, 7 - ((today + 6) % 7));
      return weekdays.map((m) => place(m, addDaysToKey(monday, (weekdayOf(m[0]) + 6) % 7)));
    }
    if (/\b(?:volgende|next|weken|weeks|dagen|days)\b|(?<!deze |this )\bweek\b/.test(words)) return [];
    // Said on a Friday, "vrijdag" can be today or in a week.
    return weekdays.map((m) => {
      const ahead = (weekdayOf(m[0]) - today + 7) % 7;
      return place(m, ahead === 0 ? null : addDaysToKey(from, ahead));
    });
  }
  const said = (pattern: string, ahead: number) => {
    const m = new RegExp(`\\b(?:${pattern})\\b`).exec(words);
    return m ? [place(m, addDaysToKey(from, ahead))] : [];
  };
  const later = said("overmorgen|(?:the )?day after tomorrow", 2);
  if (later.length > 0) return later;
  const tomorrow = said("(?<!goeden? |\\bde )morgen(?:avond|middag|ochtend|vroeg)?|tomorrow", 1);
  return tomorrow.length > 0 ? tomorrow : said("vandaag|vanavond|vanmiddag|today|tonight", 0);
}

const WEEKDAY_BEFORE = new RegExp(`(?<![a-z])(${WEEKDAY})[.,]? ?(?:de |the )?$`);
const ONLY_WEEKDAY = new RegExp(`^${WEEKDAY}$`);
const WEEKDAY_BEHIND = new RegExp(`^${REST_OF_DATE} ?\\((${WEEKDAY})\\)`);
const YEAR_BEHIND = new RegExp(`^(?: ${MONTH}(?![a-z])\\.?)?[ /.-](20[2-4]\\d)(?![\\d:])`);
const DATE_BEHIND = new RegExp(
  `^[.,]? ?(?:de |the )?\\d{1,2}` +
    `(?:(?:e|ste|de|st|nd|rd|th)(?![a-z])| ${MONTH}(?![a-z])|${NO_HOURS}${AFTER_DAY}|[-/](?:0?[1-9]|1[0-2])(?!\\d))(?! ?(?:uur|u|h)\\b)`,
);
/** Around "vrijdag" or "morgen": which one it is stands beside it, and that was not copied. */
const OTHER_BEFORE = /(?<![a-z])(?:volgende|next|vorige|afgelopen|last|elke|iedere|every|each)(?: week)?(?: op| on)? $/;
const OTHER_BEHIND = /^(?:(?: (?!(?:en|and|deze|this) )[a-z\d]+){0,6} (?:week|weken|weeks)| (?:over|in) [a-z\d]+ (?:dagen|days))(?![a-z])/;

/** Does what stands beside it say another day? A weekday that does not fit, another year, or the rest of the date. */
function contradicted(source: string, { day, start, end }: Place, counted: boolean): boolean {
  if (!day) return true;
  const behind = source.slice(end, end + 40);
  const weekday = WEEKDAY_BEFORE.exec(source.slice(Math.max(0, start - 30), start))?.[1] ?? WEEKDAY_BEHIND.exec(behind)?.[1];
  // In "donderdag, vrijdag en zaterdag" each is a day by itself.
  const list = ONLY_WEEKDAY.test(source.slice(start, end));
  if (weekday && !list && weekdayOf(weekday) !== weekdayOfKey(day)) return true;
  if (counted) return DATE_BEHIND.test(behind);
  const year = YEAR_BEHIND.exec(behind)?.[1];
  return year !== undefined && year !== day.slice(0, 4);
}

/** "Goede morgen" and "om 7 uur in de morgen": the word stands there, but it is no day. */
export const noDay = (source: string, at: number, words: string) =>
  /^morgen/.test(words) && /(?<![a-z])(?:goeden?|de) $/.test(source.slice(Math.max(0, at - 8), at));

/**
 * The days that these words name, counted from the day the message was written. `source` is the
 * whole message and `at` where the words stand in it: "9 januari" with "vrijdag" in front of it
 * names nothing when the ninth is a Saturday.
 */
export function daysNamed(source: string, at: number, words: string, from: string): Named<string>[] {
  const written = writtenDays(words, from);
  const counted = written.length === 0;
  if (noDay(source, at, words)) return [];
  const before = source.slice(Math.max(0, at - 30), at);
  const behind = source.slice(at + words.length, at + words.length + 80);
  if (counted && (OTHER_BEFORE.test(before) || OTHER_BEHIND.test(behind))) return [];
  const places = counted ? countedDays(words, from) : written;
  const fits = places.filter((p) => !contradicted(source, { ...p, start: at + p.start, end: at + p.end }, counted));
  return fits.flatMap(({ day, end }, i) => {
    if (!day) return [];
    const next = fits[i + 1];
    const more = next?.day && THROUGH.test(words.slice(end, next.start)) ? daysBetweenKeys(day, next.day) : 0;
    const between = Array.from({ length: more > 14 ? 0 : Math.max(0, more - 1) }, (_, n) => addDaysToKey(day, n + 1));
    return [{ value: day, sure: !counted }, ...between.map((value) => ({ value, sure: false }))];
  });
}

/* ----- numbers and hours ------------------------------------------------------- */

const NUMBERS = [
  ...["een|één|one", "twee|two", "drie|three", "vier|four", "vijf|five", "zes|six", "zeven|seven", "acht|eight", "negen|nine"],
  ...["tien|ten", "elf|eleven", "twaalf|twelve", "dertien|thirteen", "veertien|fourteen", "vijftien|fifteen"],
  ...["zestien|sixteen", "zeventien|seventeen", "achttien|eighteen", "negentien|nineteen", "twintig|twenty"],
];
export const NUMBER_WORDS: ReadonlySet<string> = new Set(NUMBERS.flatMap((names) => names.split("|")));
/** What has a number of its own: "kamer 12", "toestel 1730", "Voorbeeldkade 12". */
const NUMBERED =
  "(?:\\p{L}(?:straat|laan|weg|plein|kade|gracht|dijk|singel|street|road)|" +
  "(?<!\\p{L})(?:kamer|zaal|tafel|verdieping|etage|toestel|week|nummer|nr|room|table|floor))\\.?[ :]*";
const MONEY_BEFORE = "(?:€|(?<!\\p{L})(?:eur|euro|tarief|uurloon|rate))[ :]*";
const MONEY_BEHIND = " ?(?:€|euro?(?!\\p{L})|%|procent|p/u)| per (?:uur|hour)";

const OR = "(?: (?:à|a|of|or|tot|to) | ?- ?)";
/** "2 of", "2-" and "twee à", with a number behind it. */
const RANGE_BEFORE = new RegExp(`(?<![\\d\\p{L}:.,/-])(?:(\\d{1,2})|${NUMBERS.join("|")})${OR}$`, "u");
const RANGE_BEHIND = new RegExp(`^${OR}(?:\\d{1,2}(?![:.]?\\d)|(?:${NUMBERS.join("|")})(?!\\p{L}))`, "u");
const NOT_COUNTED_BEFORE = new RegExp(`(?:\\d[.,/:-]?|${MONEY_BEFORE})$`, "u");
const NUMBERED_BEFORE = new RegExp(`${NUMBERED}$`, "u");
const NOT_COUNTED_BEHIND = new RegExp(
  `^(?::|[.,/-]\\d| ?(?:uur|u|h|e)(?!\\p{L})|${MONEY_BEHIND}| ${MONTH}(?!\\p{L})|` +
    " (?:paar|few|couple|jaar|jaren|years?|gast(?:en)?|guests?|couverts?|covers?|pax|gang(?:en)?|courses?|tafels?|tables?|kamers?|rooms?|" +
    "zalen|dag(?:en)?|days?|we(?:ek|ken|eks?)|maand(?:en)?|months?|dienst(?:en)?|shifts?|sterren|stars?|minuten|minutes|keer|times)(?!\\p{L}))",
  "u",
);
/** "Een diner voor 12 personen": those are the guests. */
const GUESTS_BEFORE = /(?:(?<!\p{L})(?:voor|for|van|of|groep|group|party)|diner|dinner|lunch|brunch|buffet|borrel) $/u;
const GUESTS_BEHIND = /^ (?:perso(?:on|nen)|pers|man|mensen|people|persons?)(?!\p{L})/u;
const PEOPLE =
  "koks?|cooks?|chefs?|commis|hulp(?:en)?|kracht(?:en)?|medewerkers?|staff|man|mens(?:en)?|perso(?:on|nen)|people|persons?|bediening|" +
  "waiters?|waitress(?:es)?|servers?|obers?|hosts?|hostess(?:es)?|runners?|patissiers?|nodig|needed";
/** "2 koks", "3x ontbijtkok" · and with other words in between, "2 ervaren sous-chefs". */
const PEOPLE_NEXT = new RegExp(`^ ?x? ?[\\p{L}-]*(?:${PEOPLE})(?!\\p{L})`, "u");
const PEOPLE_BEHIND = new RegExp(`^ ?x?(?: \\p{L}[\\p{L}-]*){0,2} ?[\\p{L}-]*(?:${PEOPLE})(?!\\p{L})`, "u");

/**
 * Do these words say how many people, from 1 to 20? Not when the number belongs to something else,
 * also when that was not copied: "3 koks" in "2 of 3 koks". Only next to people it is `sure`.
 */
export function numberNamed(words: string, value: number, source = words, at = 0): Named<number> | null {
  const names = NUMBERS[value - 1];
  if (!names) return null;
  // "Een kok" is one, but nobody counted.
  const uncounted = value === 1 ? "|an?" : "";
  const self = new RegExp(`(?<![\\d\\p{L}])(?:${value}(?!\\d)|(?:${names}${uncounted})(?!\\p{L}))`, "gu");
  const found = [...words.matchAll(self)].flatMap((m) => {
    const start = at + m.index;
    const before = source.slice(Math.max(0, start - 30), start);
    const behind = source.slice(start + m[0].length, start + m[0].length + 60);
    const range = RANGE_BEFORE.exec(before);
    // "Vrijdag 8 - 2 koks" is no range.
    if ((range && !(Number(range[1]) >= value)) || RANGE_BEHIND.test(behind)) return [];
    if (NOT_COUNTED_BEFORE.test(before) || NOT_COUNTED_BEHIND.test(behind)) return [];
    // "Volgende week 2 koks", but not "kamer 12 een kok".
    if (NUMBERED_BEFORE.test(before) && !PEOPLE_NEXT.test(behind)) return [];
    if (GUESTS_BEFORE.test(before) && GUESTS_BEHIND.test(behind)) return [];
    const people = PEOPLE_BEHIND.test(behind) || /(?:aantal|nodig|number)[: ]*$/.test(before);
    return [{ value, sure: people && !/^(?:een|an?)$/.test(m[0]) }];
  });
  return found.find((one) => one.sure) ?? found[0] ?? null;
}

/** "9" and "05" as "09:05". Midnight is "00:00". */
export const clockTime = (hour: number, minutes: string) => `${String(hour % 24).padStart(2, "0")}:${minutes}`;

const HOUR_WORD = "(?: ?(?:uur|u|h)(?!\\p{L}))?";
const HOURS = new RegExp(
  `(?<!\\p{L})half (\\d{1,2}|${NUMBERS.slice(0, 12).join("|")})(?![\\d\\p{L}])` +
    // "Volgende week 10:00" and "zaal 10-18" are hours, "kamer 1015" is not.
    `|(?:(?=\\d{1,2}(?:[:.]\\d\\d| ?(?:uur|u|h)(?!\\p{L})| ?(?:-|tot|to) ?\\d))|(?<!${NUMBERED}))` +
    `(?<!\\d|${MONEY_BEFORE}|(?:kwart|quarter) (?:over|voor|past|to) )(\\d{1,2})(?:[:.]([0-5]\\d)| ?[uh]([0-5]\\d)|([0-5]\\d))?` +
    `(?![:.,]?\\d|${MONEY_BEHIND}| ${MONTH}(?!\\p{L}))${HOUR_WORD}(?: ?([ap])\\.?m(?!\\p{L}))?`,
  "gu",
);

/**
 * The hours in these words, in the order they stand there, each with everything it can mean. What
 * stands around the words in `source` counts: "17.50" is no hour when "€" stands before it.
 */
export function hoursNamed(words: string, source = words, at = 0): Named<string>[][] {
  const begin = Math.max(0, at - 30);
  const near = source.slice(begin, at + words.length + 12);
  const found = [...near.matchAll(HOURS)].filter((m) => m.index >= at - begin && m.index < at - begin + words.length);
  // With "10 tot 18" nobody means ten in the evening.
  const until24 = found.some((m) => Number(m[2]) > 12);
  return found.flatMap((m) => {
    const [whole, half, digits] = m;
    if (half) {
      const hour = Number(half) || NUMBERS.findIndex((names) => names.split("|").includes(half)) + 1;
      return hour >= 1 && hour <= 12 ? [[hour + 11, hour + 23].map((h) => ({ value: clockTime(h, "30"), sure: false }))] : [];
    }
    const hour = Number(digits);
    const minutes = m[3] ?? m[4] ?? m[5];
    if (hour > 24) return [];
    if (m[6]) return [[{ value: clockTime((hour % 12) + (m[6] === "p" ? 12 : 0), minutes ?? "00"), sure: true }]];
    const written = clockTime(hour, minutes ?? "00");
    // "14" alone can be the number of anything.
    const clear = found.length > 1 || !/^\d{1,2}$/.test(whole);
    if (hour >= 12 || whole.startsWith("0")) return [[{ value: written, sure: clear }]];
    // "5 uur" can be in the afternoon.
    return [[{ value: written, sure: until24 || minutes !== undefined }, { value: clockTime(hour + 12, minutes ?? "00"), sure: false }]];
  });
}
