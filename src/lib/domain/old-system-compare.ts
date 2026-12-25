/**
 * Side by side, before the switch: what the old planning system has per day against what
 * stands here. It only reads. The database itself refuses a write in here (`readOnly`).
 */
import { and, eq, gte, inArray, lt, ne, or, sql } from "drizzle-orm";

import { toCsv } from "@/lib/csv";
import { chefs, clients, externalRefs, placements, shiftHours, shifts } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { readHours, readPlaces, readShifts, when, type FileRow } from "@/lib/domain/old-system-file";
import { loadKnown, makeMatcher, OLD_SYSTEM } from "@/lib/domain/old-system-match";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";

export function readOnly<T>(work: (tx: TxConn) => Promise<T>): Promise<T> {
  return withTx(async (tx) => {
    await tx.execute(sql`set transaction read only`);
    return work(tx);
  });
}

export type Totals = { shifts: number; places: number; chefs: number; minutes: number };
export type Comparison = {
  days: { day: string; old: Totals; here: Totals; /** With names: for the office only. */ differences: string[] }[];
  /** Rows of the files that could not be compared, with the reason. */
  unreadable: string[];
  equal: boolean;
};

/** A shift, the same way for both systems. A chef who is not known here has the name as key. */
type Side = {
  client: string;
  clientId: string | null;
  startsAt: Date;
  endsAt: Date;
  role: string;
  headcount: number;
  chefs: Map<string, { name: string; minutes: number }>;
};

const hours = (minutes: number) => `${(minutes / 60).toFixed(2).replace(".", ",")} uur`;
const title = (s: Side) => `${s.client}, ${when(s.startsAt, s.endsAt)}`;
const length = (s: { startsAt: Date; endsAt: Date }) => Math.round((+s.endsAt - +s.startsAt) / 60_000);

/**
 * Days count in Dutch time, on the day a shift starts. Hours are the planned hours of the
 * chefs on a shift; with an hours file they are the worked hours, on both sides.
 */
export async function compareWithOldSystem(input: {
  shifts: string;
  chefs: string;
  hours?: string;
  /** First and last day, YYYY-MM-DD. */
  from: string;
  to: string;
}): Promise<Comparison> {
  const files = {
    shifts: readShifts(input.shifts).rows,
    chefs: readPlaces(input.chefs).rows,
    hours: input.hours === undefined ? null : readHours(input.hours).rows,
  };
  const unreadable: string[] = [];
  const readable = <T extends object>(file: string, rows: FileRow<T>[], sameKey: (row: FileRow<T>) => string) => {
    const seen = new Set<string>();
    return rows.flatMap((row) => {
      const twice = seen.has(sameKey(row)) ? "staat twee keer in het bestand" : undefined;
      seen.add(sameKey(row));
      const problem = row.problem ?? twice;
      if (problem) unreadable.push(`${file} rij ${row.line}, dienst ${row.number}: ${problem}`);
      return problem ? [] : [{ line: row.line, number: row.number, ...row.value! }];
    });
  };
  const oldShifts = readable("diensten", files.shifts, (r) => r.number);
  const perChef = (r: FileRow<{ chefNumber: string; chef: string }>) => `${r.number}|${r.value?.chefNumber}|${r.value?.chef}`;
  const oldPlaces = readable("chefs", files.chefs, perChef);
  const oldHours = files.hours && readable("uren", files.hours, perChef);
  const numbers = new Set(files.shifts.map((r) => r.number));
  for (const [file, rows] of [["chefs", oldPlaces], ["uren", oldHours ?? []]] as const) {
    for (const row of rows) {
      if (!numbers.has(row.number)) unreadable.push(`${file} rij ${row.line}: dienst ${row.number} staat niet in het bestand met diensten`);
    }
  }

  const inPeriod = (at: Date) => amsterdamDayKey(at) >= input.from && amsterdamDayKey(at) <= input.to;
  const db = await readOnly((tx) => load(tx, input, [...numbers]));
  const clientOf = makeMatcher("client", db.known.client, oldShifts.map((s) => ({ number: s.clientNumber, name: s.client })));
  const chefOf = makeMatcher("chef", db.known.chef, [...oldPlaces, ...(oldHours ?? [])].map((p) => ({ number: p.chefNumber, name: p.chef })));

  const chefsInFile = (number: string, planned: number): Side["chefs"] => {
    const found: Side["chefs"] = new Map();
    const put = (row: { chefNumber: string; chef: string }, minutes: number) => {
      const match = chefOf({ number: row.chefNumber, name: row.chef });
      const name = "id" in match ? match.name : `${row.chef || row.chefNumber} (hier niet herkend)`;
      found.set("id" in match ? match.id : name, { name, minutes });
    };
    for (const row of oldPlaces) if (row.number === number) put(row, oldHours ? 0 : planned);
    for (const row of oldHours ?? []) if (row.number === number) put(row, row.workedMinutes);
    return found;
  };
  const hereSide = (s: (typeof db.shifts)[number]): Side => ({
    client: s.client,
    clientId: s.clientId,
    startsAt: s.startsAt,
    endsAt: s.endsAt,
    role: s.role,
    headcount: s.headcount,
    chefs: new Map(
      db.places
        .filter((p) => p.shiftId === s.id)
        .map((p) => [p.chefId, { name: p.name, minutes: oldHours ? (p.workedMinutes ?? 0) : length(s) }]),
    ),
  });

  const days = new Map<string, Comparison["days"][number]>();
  const none = (): Totals => ({ shifts: 0, places: 0, chefs: 0, minutes: 0 });
  for (let day = input.from; day <= input.to; day = addDaysToKey(day, 1)) {
    days.set(day, { day, old: none(), here: none(), differences: [] });
  }
  const count = (side: "old" | "here", s: Side) => {
    const totals = days.get(amsterdamDayKey(s.startsAt))?.[side];
    if (!totals) return;
    totals.shifts += 1;
    totals.places += s.headcount;
    totals.chefs += s.chefs.size;
    for (const chef of s.chefs.values()) totals.minutes += chef.minutes;
  };

  const paired = new Set<string>();
  for (const row of oldShifts) {
    const linked = db.shifts.find((s) => s.number === row.number);
    if (linked) paired.add(linked.id);
    const here = linked && linked.status !== "cancelled" ? hereSide(linked) : null;
    if (!inPeriod(row.startsAt) && !(here && inPeriod(here.startsAt))) continue;

    const client = clientOf({ number: row.clientNumber, name: row.client });
    const old: Side = {
      client: row.client || `oud nummer ${row.clientNumber}`,
      clientId: "id" in client ? client.id : null,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      role: row.roleNeeded,
      headcount: row.headcount,
      chefs: chefsInFile(row.number, length(row)),
    };
    count("old", old);
    if (here) count("here", here);
    const day = days.get(amsterdamDayKey(inPeriod(row.startsAt) ? row.startsAt : here!.startsAt))!;
    const found = here ? differencesOf(old, here, oldHours !== null) : [linked ? "is hier geannuleerd" : "staat hier niet"];
    day.differences.push(...found.map((text) => `dienst ${row.number}, ${title(old)}: ${text}`));
  }
  for (const s of db.shifts) {
    if (paired.has(s.id) || s.status === "cancelled" || !inPeriod(s.startsAt)) continue;
    const here = hereSide(s);
    count("here", here);
    const number = s.number ? `dienst ${s.number}, ` : "";
    days.get(amsterdamDayKey(s.startsAt))!.differences.push(`${number}${title(here)}: staat alleen hier`);
  }

  const list = [...days.values()];
  return { days: list, unreadable, equal: !unreadable.length && list.every((d) => !d.differences.length) };
}

function differencesOf(old: Side, here: Side, worked: boolean): string[] {
  const found: string[] = [];
  const both = (what: string, there: string | number, now: string | number) => {
    if (there !== now) found.push(`${what} oud ${there}, hier ${now}`);
  };
  if (old.clientId !== here.clientId) found.push(`andere klant, hier ${here.client}`);
  both("tijd", when(old.startsAt, old.endsAt), when(here.startsAt, here.endsAt));
  both("functie", formatShiftRole(old.role), formatShiftRole(here.role));
  both("aantal", old.headcount, here.headcount);
  for (const [id, chef] of old.chefs) {
    const same = here.chefs.get(id);
    if (!same) found.push(`${chef.name} staat alleen in het oude systeem op de dienst`);
    // Planned hours follow from the times, and those are compared above.
    else if (worked) both(chef.name, hours(chef.minutes), hours(same.minutes));
  }
  for (const [id, chef] of here.chefs) if (!old.chefs.has(id)) found.push(`${chef.name} staat alleen hier op de dienst`);
  return found;
}

async function load(tx: TxConn, { from, to }: { from: string; to: string }, numbers: string[]) {
  const refs = await tx
    .select({ id: externalRefs.entityId, number: externalRefs.externalId })
    .from(externalRefs)
    .where(and(eq(externalRefs.provider, OLD_SYSTEM), eq(externalRefs.entityType, "shift")));
  const numberOf = new Map(refs.map((r) => [r.id, r.number]));
  const inFile = refs.filter((r) => numbers.includes(r.number)).map((r) => r.id);
  // A shift that moved to another day has to be found on its number.
  const wanted = or(
    and(gte(shifts.startsAt, amsterdamMidnightUtc(from)), lt(shifts.startsAt, amsterdamMidnightUtc(addDaysToKey(to, 1)))),
    inArray(shifts.id, inFile),
  );
  const shiftRows = await tx
    .select({
      id: shifts.id, clientId: shifts.clientId, client: clients.companyName, startsAt: shifts.startsAt,
      endsAt: shifts.endsAt, role: shifts.roleNeeded, headcount: shifts.headcount, status: shifts.status,
    })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(wanted);
  const places = await tx
    .select({ shiftId: placements.shiftId, chefId: placements.chefId, name: chefs.fullName, workedMinutes: shiftHours.workedMinutes })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .leftJoin(shiftHours, and(eq(shiftHours.placementId, placements.id), ne(shiftHours.status, "void")))
    .where(and(wanted, inArray(placements.status, ["confirmed", "completed"])));
  return {
    shifts: shiftRows.map((s) => ({ ...s, number: numberOf.get(s.id) ?? null })),
    places,
    known: await loadKnown(tx),
  };
}

/** Per day and in total, without a single name: this one may be shared. */
export function sharedCounts({ days, unreadable }: Comparison): string {
  const sum = (side: "old" | "here"): Totals =>
    days.reduce(
      (all, { [side]: d }) => ({
        shifts: all.shifts + d.shifts, places: all.places + d.places, chefs: all.chefs + d.chefs, minutes: all.minutes + d.minutes,
      }),
      { shifts: 0, places: 0, chefs: 0, minutes: 0 },
    );
  /** Hours with two decimals, which is how an amount is written too. */
  const inHours = (minutes: number) => ({ cents: Math.round((minutes * 100) / 60) });
  const row = (name: string, old: Totals, here: Totals, differences: number) => [
    name, old.shifts, here.shifts, old.places, here.places, old.chefs, here.chefs,
    inHours(old.minutes), inHours(here.minutes), differences,
  ];
  return toCsv(
    ["dag", "diensten oud", "diensten hier", "plekken oud", "plekken hier", "chefs oud", "chefs hier", "uren oud", "uren hier", "verschillen"],
    [
      ...days.map((d) => row(d.day, d.old, d.here, d.differences.length)),
      row("totaal", sum("old"), sum("here"), days.reduce((n, d) => n + d.differences.length, 0)),
      ["rijen die niet te vergelijken waren", "", "", "", "", "", "", "", "", unreadable.length],
    ],
  );
}
