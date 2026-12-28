/**
 * Reads the three files a person makes from the old planning system: shifts, chefs, hours.
 * Layout and examples: docs/ops/moving-from-the-old-system.md. Opens no database.
 *
 * Every row comes back with its values or with what is wrong with it, so one bad row never
 * stops the rest. Only a file that misses a column is refused as a whole.
 */
import { vakniveauEnum } from "@/lib/db/schema";
import { addDaysToKey, dutchInputValue, formatDutchRange, parseDutchDateTime } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";

type Role = (typeof vakniveauEnum.enumValues)[number];

export type FileRow<T> = {
  /** As the row number reads in Excel. */
  line: number;
  /** The shift number of the old system. */
  number: string;
} & ({ value: T; problem?: undefined } | { value?: undefined; problem: string });

export type OldFile<T> = { rows: FileRow<T>[]; unusedColumns: string[] };

export type OldShift = {
  clientNumber: string;
  client: string;
  startsAt: Date;
  endsAt: Date;
  roleNeeded: Role;
  headcount: number;
  clientRateCents: number | null;
  chefRateCents: number | null;
  city: string | null;
  location: string | null;
};
export type OldPlace = { chefNumber: string; chef: string; chefRateCents: number | null };
export type OldHours = {
  clientNumber: string;
  client: string;
  roleNeeded: Role | null;
  chefNumber: string;
  chef: string;
  startedAt: Date;
  endedAt: Date;
  breakMinutes: number;
  workedMinutes: number;
  clientRateCents: number | null;
  chefRateCents: number | null;
  /** What the old system already did with these hours. */
  done: ("goedgekeurd" | "gefactureerd" | "betaald")[];
};

/** The file cannot be used at all. */
export class FileProblem extends Error {}

/* ----- time ------------------------------------------------------------------------- */

const HOUR = 3600_000;

/**
 * The moment a Dutch clock shows this day and time. A form guesses in the two nights the clock
 * changes; here it is about hours that get paid. So an hour that does not exist is refused,
 * and one that comes twice asks for the `season`: "z" for summer time, "w" for winter time.
 */
export function dutchMoment(day: string, time: string, season?: string): Date | "never" | "twice" {
  const shows = (at: Date) => dutchInputValue(at) === `${day}T${time}`;
  const first = parseDutchDateTime(day, time);
  if (!first || !shows(first)) return "never";
  const second = new Date(first.getTime() + HOUR);
  if (!shows(second)) return first;
  return season ? (season === "z" ? first : second) : "twice";
}

/** "ma 11 jan 2027 · 08:00–16:00", in Dutch time. */
export const when = (start: Date, end: Date): string =>
  formatDutchRange(start, end, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/**
 * `2027-01-11`, from that or from the way a Dutch Excel writes it: `11-1-2027`. Not with
 * slashes: an English Excel means 1 November with `11/1/2027`.
 */
export function dayKey(text: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const dutch = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(text);
  const key = iso ? text : dutch && `${dutch[3]}-${dutch[2].padStart(2, "0")}-${dutch[1].padStart(2, "0")}`;
  // 31 February would become a day in March.
  return key && addDaysToKey(key, 0) === key ? key : null;
}

/** The minutes that get paid. */
export const minutesWorked = (v: { startedAt: Date; endedAt: Date; breakMinutes: number }): number =>
  Math.floor((v.endedAt.getTime() - v.startedAt.getTime()) / 60_000) - v.breakMinutes;

/* ----- the file --------------------------------------------------------------------- */

/** Excel on Windows still writes the old Western character set when nobody chooses UTF-8. */
export function decodeFile(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function parseCsv(text: string): string[][] {
  const firstLine = text.split("\n", 1)[0];
  const separator = [";", "\t"].find((s) => firstLine.includes(s)) ?? ",";
  const records: string[][] = [[""]];
  let quoted = false;
  const body = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // Guessing here would glue rows together, and the shifts in between would be gone without a word.
  const misplaced = () => new FileProblem(`Rij ${records.length}: een aanhalingsteken staat verkeerd of wordt niet gesloten.`);
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    const record = records[records.length - 1];
    const cell = record.length - 1;
    if (quoted && char === '"') {
      if (body[i + 1] === '"') record[cell] += body[++i];
      else if ([undefined, separator, "\n"].includes(body[i + 1])) quoted = false;
      else throw misplaced();
    } else if (quoted) record[cell] += char;
    else if (char === '"' && !record[cell]) quoted = true;
    else if (char === separator) record.push("");
    else if (char === "\n") records.push([""]);
    else record[cell] += char;
  }
  if (quoted) throw misplaced();
  return records;
}

const roleKey = (text: string) => text.toLowerCase().replace(/[^a-z]+/g, " ").trim();
/** Our own words for a role, and the names the old system used for the same work. */
const ROLES = new Map<string, Role>([
  ...vakniveauEnum.enumValues.flatMap((role): [string, Role][] => [
    [roleKey(role), role],
    [roleKey(formatShiftRole(role)), role],
  ]),
  ["keukenassistent", "keukenhulp"],
  ["zelfstandig werkend kok", "chef_de_partie"],
  ["souschef", "sous_chef"],
  ["chef kok", "chef_de_cuisine"],
  ["head chef", "chef_de_cuisine"],
]);

/** Reads the cells of one row and collects what is wrong with them. */
function reader(cells: Map<string, string>) {
  const wrong: string[] = [];
  const text = (column: string) => cells.get(column) ?? "";
  const must = (column: string) => {
    if (!text(column)) wrong.push(`${column} is leeg`);
    return text(column);
  };
  const moment = (day: string, column: string): Date => {
    const found = /^(\d{1,2})[:.](\d{2})(?::00)?\s?([zw])?$/i.exec(must(column));
    const [hour, minute] = [Number(found?.[1]), Number(found?.[2])];
    if (!found || hour > 23 || minute > 59) {
      if (text(column)) wrong.push(`${column} "${text(column)}" is geen tijd, schrijf 08:00`);
      return new Date(0);
    }
    const time = `${found[1].padStart(2, "0")}:${found[2]}`;
    const at = dutchMoment(day, time, found[3]?.toLowerCase());
    if (at === "never") wrong.push(`${time} bestaat niet op ${day}: die nacht gaat de klok een uur vooruit`);
    if (at === "twice") {
      wrong.push(`${time} komt op ${day} twee keer voor: schrijf ${time}z voor zomertijd of ${time}w voor wintertijd`);
    }
    return at instanceof Date ? at : new Date(0);
  };
  return {
    wrong,
    text,
    must,
    whole(column: string, least: number): number {
      const n = /^\d{1,4}$/.test(must(column)) ? Number(text(column)) : NaN;
      if (text(column) && !(n >= least)) wrong.push(`${column} "${text(column)}" is geen heel getal vanaf ${least}`);
      return n;
    },
    cents(column: string): number | null {
      if (!text(column)) return null;
      const found = /^€?\s*(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text(column));
      if (!found) wrong.push(`${column} "${text(column)}" is geen bedrag, schrijf 45,50`);
      return found ? Number(found[1]) * 100 + Number((found[2] ?? "").padEnd(2, "0")) : null;
    },
    yes(column: string): boolean {
      const answer = must(column).toLowerCase();
      if (answer && answer !== "ja" && answer !== "nee") wrong.push(`${column} "${text(column)}" moet ja of nee zijn`);
      return answer === "ja";
    },
    role(): Role | null {
      const role = ROLES.get(roleKey(text("functie")));
      if (text("functie") && !role) {
        wrong.push(`functie "${text("functie")}" is hier niet bekend, kies uit: ${vakniveauEnum.enumValues.map(formatShiftRole).join(", ")}`);
      }
      return role ?? null;
    },
    /** An end at or before the start is on the next day. */
    span(): [Date, Date] {
      const day = dayKey(must("datum"));
      if (!day) {
        if (text("datum")) wrong.push(`datum "${text("datum")}" is geen datum, schrijf 2027-01-31`);
        return [new Date(0), new Date(0)];
      }
      const clock = (column: string) => text(column).replace(/^(\d)([:.])/, "0$1$2").replace(".", ":").slice(0, 5);
      // Midnight at the end of a day, as some systems write it.
      if (/^24[:.]00/.test(text("tot"))) cells.set("tot", "00:00");
      if (text("van") && clock("van") === clock("tot")) wrong.push("van en tot zijn gelijk");
      const nextDay = clock("tot") <= clock("van");
      return [moment(day, "van"), moment(nextDay ? addDaysToKey(day, 1) : day, "tot")];
    },
  };
}
type Reader = ReturnType<typeof reader>;

function readRows<T>(file: string, text: string, columns: string[], read: (cells: Reader) => T): OldFile<T> {
  const [header, ...records] = parseCsv(text).map((record) => record.map((cell) => cell.trim()));
  const names = header.map((name) => name.toLowerCase());
  const missing = columns.filter((column) => !names.includes(column));
  if (missing.length) throw new FileProblem(`In het bestand met ${file} ontbreken deze kolommen: ${missing.join(", ")}.`);
  const twice = columns.filter((column) => names.indexOf(column) !== names.lastIndexOf(column));
  if (twice.length) throw new FileProblem(`In het bestand met ${file} staan deze kolommen twee keer: ${twice.join(", ")}.`);

  const rows: FileRow<T>[] = [];
  records.forEach((record, i) => {
    if (record.every((cell) => !cell)) return;
    const cells = reader(new Map(names.map((name, column) => [name, record[column] ?? ""])));
    // 45,50 in a file with commas is two cells, and then every rate behind it is wrong.
    if (record.length > names.length) {
      cells.wrong.push("er zijn meer cellen dan kolommen, zet een cel met een komma of ; erin tussen aanhalingstekens");
    }
    const at = { line: i + 2, number: cells.must("dienst") };
    const value = read(cells);
    rows.push(cells.wrong.length ? { ...at, problem: cells.wrong.join("; ") } : { ...at, value });
  });
  return { rows, unusedColumns: names.filter((name) => name && !columns.includes(name)) };
}

const mustName = (who: "klant" | "chef", cells: Reader) => {
  if (!cells.text(who) && !cells.text(`${who}nummer`)) cells.wrong.push(`${who} en ${who}nummer zijn leeg`);
};

export const readShifts = (text: string): OldFile<OldShift> =>
  readRows(
    "diensten",
    text,
    ["dienst", "klantnummer", "klant", "datum", "van", "tot", "functie", "aantal", "klanttarief", "cheftarief", "stad", "locatie"],
    (cells) => {
      mustName("klant", cells);
      const [startsAt, endsAt] = cells.span();
      cells.must("functie");
      return {
        clientNumber: cells.text("klantnummer"),
        client: cells.text("klant"),
        startsAt,
        endsAt,
        roleNeeded: cells.role()!,
        headcount: cells.whole("aantal", 1),
        clientRateCents: cells.cents("klanttarief"),
        chefRateCents: cells.cents("cheftarief"),
        city: cells.text("stad") || null,
        location: cells.text("locatie") || null,
      };
    },
  );

export const readPlaces = (text: string): OldFile<OldPlace> =>
  readRows("chefs", text, ["dienst", "chefnummer", "chef", "cheftarief"], (cells) => {
    mustName("chef", cells);
    return { chefNumber: cells.text("chefnummer"), chef: cells.text("chef"), chefRateCents: cells.cents("cheftarief") };
  });

export const readHours = (text: string): OldFile<OldHours> =>
  readRows(
    "uren",
    text,
    ["dienst", "klantnummer", "klant", "functie", "chefnummer", "chef", "datum", "van", "tot", "pauze", "klanttarief", "cheftarief", "goedgekeurd", "gefactureerd", "betaald"],
    (cells) => {
      mustName("chef", cells);
      const [startedAt, endedAt] = cells.span();
      const breakMinutes = cells.whole("pauze", 0);
      const workedMinutes = minutesWorked({ startedAt, endedAt, breakMinutes });
      if (!cells.wrong.length && workedMinutes <= 0) cells.wrong.push("de pauze is langer dan de gewerkte tijd");
      return {
        clientNumber: cells.text("klantnummer"),
        client: cells.text("klant"),
        roleNeeded: cells.role(),
        chefNumber: cells.text("chefnummer"),
        chef: cells.text("chef"),
        startedAt,
        endedAt,
        breakMinutes,
        workedMinutes,
        clientRateCents: cells.cents("klanttarief"),
        chefRateCents: cells.cents("cheftarief"),
        done: (["goedgekeurd", "gefactureerd", "betaald"] as const).filter((column) => cells.yes(column)),
      };
    },
  );
