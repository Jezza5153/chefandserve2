/**
 * Takes over what is still open in the old planning system: future shifts, the chefs on
 * them, and hours that nobody approved, billed or paid yet.
 * For the person who runs it: docs/ops/moving-from-the-old-system.md.
 *
 * Nobody hears of it. The old system already told chefs and clients, so this writes only
 * shifts, placements, hours, the old numbers and the audit log: no mail, bell, push or
 * outbox row. For the same reason it does not go through `createShift` or
 * `transitionPlacement`, and hours come in without a submit time, which is what the
 * reminder for clients looks at.
 *
 * Each row stands alone: checked, written in one transaction, or skipped with a reason.
 */
import { and, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";

import { recordAuditCore } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clients, externalRefs, placements, shiftHours, shifts } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import {
  minutesWorked,
  readHours,
  readPlaces,
  readShifts,
  when,
  type FileRow,
  type OldHours,
  type OldPlace,
  type OldShift,
} from "@/lib/domain/old-system-file";
import { loadKnown, makeMatcher, OLD_SYSTEM, type Asked, type Match } from "@/lib/domain/old-system-match";
import { lockForPlacement, placementBlocks } from "@/lib/domain/placement-guard";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";
import { amsterdamDayKey, formatDutchDateTime } from "@/lib/dutch-time";
import { humanStatus } from "@/lib/hours-labels";
import { formatShiftRole } from "@/lib/labels";

const HOUR = 3600_000;

export type ImportRow = {
  file: "diensten" | "chefs" | "uren";
  line: number;
  /** Shift number of the old system. */
  number: string;
  outcome: "new" | "changed" | "same" | "skipped";
  text: string;
};
export type ImportReport = {
  /** The name of this run, kept with every row it made. Null for a dry run. */
  run: string | null;
  rows: ImportRow[];
  /** Found on the name, so a person has to look at them once. */
  byName: string[];
  /** Not found, or not certain: for a person to sort out. */
  unknown: string[];
  /** Column names in the files that mean nothing here, usually a typing error. */
  unusedColumns: string[];
};

/** Kept with the old number in `external_refs`, for the next comparison and for undoing a run. */
export type Meta = {
  /** The run that made the row. */
  run: string;
  /** What the file last said. */
  values: object;
  madeFrom?: "hours";
  /** What stood here before these hours came in: the concept, and a chef who was still confirmed. */
  draft?: object;
  wasConfirmed?: boolean;
};

type Shift = Pick<
  typeof shifts.$inferSelect,
  | "id" | "clientId" | "startsAt" | "endsAt" | "roleNeeded" | "headcount" | "clientRateCents"
  | "chefRateCents" | "city" | "location" | "status" | "createdAt"
> & { number: string | null; meta?: Meta };
type Place = Pick<typeof placements.$inferSelect, "id" | "shiftId" | "chefId" | "status" | "chefRateCents"> & {
  meta?: Meta;
  hours?: Hours;
};
type Hours = Pick<
  typeof shiftHours.$inferSelect,
  "id" | "startedAt" | "endedAt" | "breakMinutes" | "workedMinutes" | "chefRateCents" | "clientRateCents" | "status"
> & { meta?: Meta };

/** The row is not imported, for this reason. */
class Refused extends Error {}
function refuse(why: string): never {
  throw new Refused(why);
}

const LABELS: Record<string, string> = {
  startsAt: "begin",
  endsAt: "eind",
  startedAt: "begin",
  endedAt: "eind",
  roleNeeded: "functie",
  headcount: "aantal",
  breakMinutes: "pauze",
  clientRateCents: "klanttarief",
  chefRateCents: "cheftarief",
  city: "stad",
  location: "locatie",
};
const euro = (cents: unknown) => (typeof cents === "number" ? (cents / 100).toFixed(2).replace(".", ",") : "leeg");
function show(key: string, value: unknown): string {
  if (key.endsWith("RateCents")) return euro(value);
  if (key === "roleNeeded") return formatShiftRole(String(value));
  if (/At$/.test(key)) return formatDutchDateTime(value as string, { day: "numeric", month: "short" });
  return String(value ?? "leeg");
}

/** Dates are text in the notes we keep, and an empty value can be null or missing. */
const same = (a: unknown, b: unknown) => {
  const flat = (v: unknown) => (v instanceof Date ? v.toISOString() : (v ?? null));
  return flat(a) === flat(b);
};

/**
 * What the file changed since the last import. A value the office changed here stays, unless
 * the file changed it too: then a person decides. An empty cell means "not known".
 */
function changesIn<T extends object>(file: T, last: object | undefined, here: object) {
  const set: { [K in keyof T]?: NonNullable<T[K]> } = {};
  const at = (row: object | undefined, key: keyof T) => (row as T | undefined)?.[key];
  for (const key of Object.keys(file) as (keyof T & string)[]) {
    if (file[key] === null || same(file[key], at(last, key)) || same(file[key], at(here, key))) continue;
    if (!same(at(here, key), at(last, key))) {
      refuse(
        `${LABELS[key]} is op beide plekken veranderd: hier ${show(key, at(here, key))}, in het bestand ${show(key, file[key])}`,
      );
    }
    set[key] = file[key] as NonNullable<T[typeof key]>;
  }
  return set;
}
/** "begin 11 jan, 08:00, klanttarief 45,00", in a fixed order: the database does not keep one. */
export const inWords = (values: object) =>
  Object.keys(LABELS)
    .filter((key) => key in values)
    .map((key) => `${LABELS[key]} ${show(key, (values as Record<string, unknown>)[key])}`)
    .join(", ");
const describe = (set: object, here: object) =>
  Object.entries(set)
    .map(([key, value]) => `${LABELS[key]} ${show(key, (here as Record<string, unknown>)[key])} → ${show(key, value)}`)
    .join(", ");

type Files = { shifts: FileRow<OldShift>[]; places: FileRow<OldPlace>[]; hours: FileRow<OldHours>[] };

/** What stands here already, around the days in the files. Kept up to date row by row. */
async function loadWorld(files: Files) {
  const refs = await db
    .select({ kind: externalRefs.entityType, id: externalRefs.entityId, number: externalRefs.externalId, meta: externalRefs.metaJson })
    .from(externalRefs)
    .where(and(eq(externalRefs.provider, OLD_SYSTEM), inArray(externalRefs.entityType, ["shift", "placement", "shift_hours"])));
  const refOf = new Map(refs.map((r) => [r.id, { number: r.number, meta: r.meta as Meta }]));
  const numbers = new Set([...files.shifts, ...files.places, ...files.hours].map((r) => r.number));
  const linked = refs.filter((r) => r.kind === "shift" && numbers.has(r.number)).map((r) => r.id);

  const columns = {
    id: shifts.id, clientId: shifts.clientId, startsAt: shifts.startsAt, endsAt: shifts.endsAt, roleNeeded: shifts.roleNeeded,
    headcount: shifts.headcount, clientRateCents: shifts.clientRateCents, chefRateCents: shifts.chefRateCents,
    city: shifts.city, location: shifts.location, status: shifts.status, createdAt: shifts.createdAt,
  };
  // The shifts of the file first: they too can overlap with something that is not in it.
  const mine = await db.select(columns).from(shifts).where(inArray(shifts.id, linked));
  const times = [
    ...mine.flatMap((s) => [s.startsAt, s.endsAt]),
    ...files.shifts.flatMap((r) => (r.value ? [r.value.startsAt, r.value.endsAt] : [])),
    ...files.hours.flatMap((r) => (r.value ? [r.value.startedAt, r.value.endedAt] : [])),
  ].map(Number);
  const [first, last] = [Math.min(...times), Math.max(...times)];
  const nearby = times.length
    ? and(lt(shifts.startsAt, new Date(last)), gt(shifts.endsAt, new Date(first)))
    : sql`false`;
  const inView = or(nearby, inArray(shifts.id, linked));

  const shiftRows = await db.select(columns).from(shifts).where(inView);
  const placeRows = await db
    .select({
      id: placements.id, shiftId: placements.shiftId, chefId: placements.chefId,
      status: placements.status, chefRateCents: placements.chefRateCents, hours: shiftHours,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .leftJoin(shiftHours, eq(shiftHours.placementId, placements.id))
    .where(inView);

  return {
    shifts: shiftRows.map((s): Shift => ({ ...s, number: null, ...refOf.get(s.id) })),
    places: placeRows.map(
      (p): Place => ({
        ...p,
        meta: refOf.get(p.id)?.meta,
        hours: p.hours ? { ...p.hours, meta: refOf.get(p.hours.id)?.meta } : undefined,
      }),
    ),
  };
}

export async function importFromOldSystem(input: {
  /** The text of each file. Leave out what you do not want to import. */
  shifts?: string;
  chefs?: string;
  hours?: string;
  /** From this day on (YYYY-MM-DD, day of work) the new system bills and pays. */
  cutover?: string;
  execute?: boolean;
  /** Told the name of the run before anything is saved: a run that breaks off can be undone too. */
  started?: (run: string) => void | Promise<void>;
  now?: Date;
}): Promise<ImportReport> {
  const now = input.now ?? new Date();
  const run = input.execute ? `oud-${new Date().toISOString().replace(/\D/g, "")}` : null;
  const read = {
    shifts: input.shifts === undefined ? null : readShifts(input.shifts),
    places: input.chefs === undefined ? null : readPlaces(input.chefs),
    hours: input.hours === undefined ? null : readHours(input.hours),
  };
  const files: Files = { shifts: read.shifts?.rows ?? [], places: read.places?.rows ?? [], hours: read.hours?.rows ?? [] };

  const world = await loadWorld(files);
  const people = await loadKnown(db);
  const clientRows = await db.select().from(clients).where(isNull(clients.deletedAt));
  const clientOf = new Map(clientRows.map((c) => [c.id, c]));
  const match = {
    client: makeMatcher(
      "client",
      people.client,
      [...files.shifts, ...files.hours].flatMap(({ value: v }) => (v ? [{ number: v.clientNumber, name: v.client }] : [])),
    ),
    chef: makeMatcher(
      "chef",
      people.chef,
      [...files.places, ...files.hours].flatMap(({ value: v }) => (v ? [{ number: v.chefNumber, name: v.chef }] : [])),
    ),
  };

  const byName = new Set<string>();
  const unknown = new Set<string>();
  type Found = Exclude<Match, { problem: string }>;
  function who(kind: "client" | "chef", value: Asked): Found {
    const answer = match[kind](value);
    if ("problem" in answer) {
      unknown.add(answer.problem);
      return refuse(answer.problem);
    }
    if (answer.how === "name") {
      const nr = value.number && ` (oud nummer ${value.number})`;
      byName.add(`${kind === "client" ? "klant" : "chef"} "${value.name}"${nr} = ${answer.name}`);
    }
    return answer;
  }

  if (run) await input.started?.(run);
  const write = async (work: (tx: TxConn, run: string) => Promise<void>) => {
    if (run) await withTx((tx) => work(tx, run));
  };
  const remember = (tx: TxConn, kind: "shift" | "placement" | "shift_hours", id: string, number: string, meta: Meta) =>
    tx.insert(externalRefs).values({ provider: OLD_SYSTEM, entityType: kind, entityId: id, externalId: number, metaJson: meta });
  /** The number of a client or chef that was found on the name, so the next run finds it on the number. */
  const linkNumber = async (tx: TxConn, kind: "client" | "chef", found: Found, number: string, by: string) => {
    if (found.how === "number" || found.oldNumber || !number) return;
    await tx
      .insert(externalRefs)
      .values({ provider: OLD_SYSTEM, entityType: kind, entityId: found.id, externalId: number, metaJson: { run: by } })
      .onConflictDoNothing();
  };
  const audit = (tx: TxConn, resource: string, resourceId: string, after: object, before?: object) =>
    recordAuditCore(
      { userId: null, action: `${resource}.import_old_system`, resource, resourceId, before, after },
      tx,
    );
  /** A changed row: the new values, and what the file said for the next comparison. */
  const rememberChange = async (tx: TxConn, kind: string, id: string, meta: Meta, set: object) => {
    await tx
      .update(externalRefs)
      .set({ metaJson: { ...meta, values: { ...meta.values, ...set } }, updatedAt: new Date() })
      .where(and(eq(externalRefs.provider, OLD_SYSTEM), eq(externalRefs.entityType, kind), eq(externalRefs.entityId, id)));
  };

  /** Two systems must never pay the same day. */
  const beforeCutover = (start: Date) => input.cutover !== undefined && amsterdamDayKey(start) < input.cutover;

  const seen = new Map<string, number>();
  function once(file: ImportRow["file"], line: number, what: string, why: string) {
    const key = `${file} ${what}`;
    const before = seen.get(key);
    if (before) refuse(`${why} op rij ${before}`);
    seen.set(key, line);
  }

  const chefName = (id: string) => people.chef.find((c) => c.id === id)?.name ?? "een verwijderde chef";
  const shiftOf = (number: string) => world.shifts.find((s) => s.number === number);
  const placesOn = (shiftId: string) =>
    world.places.filter((p) => p.shiftId === shiftId && ["confirmed", "completed"].includes(p.status));

  /** Where else this chef is at that time. Worked hours count as worked, the rest as planned. */
  function busy(chefId: string, shiftId: string, start: Date, end: Date): void {
    for (const p of world.places) {
      if (p.chefId !== chefId || p.shiftId === shiftId || !["accepted", "confirmed", "completed"].includes(p.status)) continue;
      const shift = world.shifts.find((s) => s.id === p.shiftId)!;
      if (shift.status === "cancelled" || p.hours?.status === "void") continue;
      const worked = p.hours && p.hours.status !== "draft" ? p.hours : null;
      const [from, to] = worked ? [worked.startedAt, worked.endedAt] : [shift.startsAt, shift.endsAt];
      if (from < end && to > start) {
        refuse(`${chefName(chefId)} staat op die tijd al bij ${clientOf.get(shift.clientId)?.companyName}, ${when(from, to)}`);
      }
    }
  }
  function full(shift: Shift): void {
    const on = placesOn(shift.id);
    if (on.length < shift.headcount) return;
    refuse(`er zijn al ${on.length} van de ${shift.headcount} gevraagde chefs: ${on.map((p) => chefName(p.chefId)).join(", ")}`);
  }

  async function insertShift(tx: TxConn, shift: Shift, by: string) {
    // Two runs side by side would both find nothing and both add the shift.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${OLD_SYSTEM}:${shift.number}`}, 0))`);
    const taken = await tx
      .select({ id: externalRefs.id })
      .from(externalRefs)
      .where(and(eq(externalRefs.provider, OLD_SYSTEM), eq(externalRefs.entityType, "shift"), eq(externalRefs.externalId, shift.number!)))
      .limit(1);
    if (taken.length) refuse("deze dienst is net door een andere import gemaakt, start opnieuw");
    const { id, number, clientId, status, createdAt, startsAt, endsAt, roleNeeded, headcount } = shift;
    const { clientRateCents, chefRateCents, city, location } = shift;
    const values = { startsAt, endsAt, roleNeeded, headcount, clientRateCents, chefRateCents, city, location };
    const dressCode = clientOf.get(clientId)?.dressCodeDefault;
    const notes = `Uit het oude systeem, dienst ${number}.`;
    await tx.insert(shifts).values({ id, clientId, status, createdAt, ...values, dressCode, notes });
    shift.meta = { ...shift.meta, run: by, values };
    await remember(tx, "shift", id, number!, shift.meta);
    await audit(tx, "shifts", id, { run: by, number });
  }

  async function shiftRow({ number, line }: At, v: OldShift): Promise<Answer> {
    once("diensten", line, number, `dienst ${number} staat ook al`);
    const client = who("client", { number: v.clientNumber, name: v.client });
    const file = {
      startsAt: v.startsAt, endsAt: v.endsAt, roleNeeded: v.roleNeeded, headcount: v.headcount,
      clientRateCents: v.clientRateCents, chefRateCents: v.chefRateCents, city: v.city, location: v.location,
    };
    const here = shiftOf(number);

    if (!here) {
      if (v.startsAt <= now) refuse(STARTED);
      if (beforeCutover(v.startsAt)) refuse(`de dienst valt voor de overstap op ${input.cutover}: die betaalt het oude systeem`);
      const twin = world.shifts.find(
        (s) =>
          s.number === null && s.clientId === client.id && s.roleNeeded === v.roleNeeded &&
          s.status !== "cancelled" && same(s.startsAt, v.startsAt),
      );
      if (twin) refuse("deze klant heeft hier al zo'n dienst op die tijd, zonder oud nummer. Is het dezelfde, laat de rij dan weg");
      const at = clientOf.get(client.id)!;
      const shift: Shift = {
        ...file, id: crypto.randomUUID(), number, clientId: client.id, status: "open", createdAt: new Date(),
        city: v.city ?? at.city, location: v.location ?? at.shiftAddress ?? at.address,
      };
      await write(async (tx, by) => {
        await insertShift(tx, shift, by);
        await linkNumber(tx, "client", client, v.clientNumber, by);
      });
      world.shifts.push(shift);
      const rates = `klant ${euro(v.clientRateCents)}, chef ${euro(v.chefRateCents)}`;
      return ["new", `${client.name}, ${when(v.startsAt, v.endsAt)}, ${formatShiftRole(v.roleNeeded)}, aantal ${v.headcount}, ${rates}`];
    }

    if (here.clientId !== client.id) {
      refuse(`de dienst staat hier bij ${clientOf.get(here.clientId)?.companyName ?? "een andere klant"}, in het bestand bij ${client.name}`);
    }
    const set = changesIn(file, here.meta?.values, here);
    if (Object.keys(set).length === 0) return ["same", here.status === "cancelled" ? "hier geannuleerd" : ""];
    const text = describe(set, here);
    if (here.status === "cancelled") refuse(`hier geannuleerd, in het bestand veranderd: ${text}`);
    const next = { ...here, ...set } as Shift;
    if (beforeCutover(next.startsAt)) refuse(`de dienst is verplaatst naar voor de overstap op ${input.cutover}, kies zelf waar hij blijft: ${text}`);
    if (here.startsAt <= now || next.startsAt <= now) refuse(`de dienst is al begonnen of voorbij, pas hem hier met de hand aan: ${text}`);
    const on = placesOn(here.id).length;
    if (set.headcount && on > set.headcount) refuse(`er staan al ${on} chefs op, het bestand vraagt er ${set.headcount}`);
    const moved = Boolean(set.startsAt || set.endsAt);
    for (const p of moved ? world.places : []) {
      if (p.shiftId === here.id && ["accepted", "confirmed"].includes(p.status)) busy(p.chefId, here.id, next.startsAt, next.endsAt);
    }
    await write(async (tx, by) => {
      const changed = await tx
        .update(shifts)
        .set({ ...set, updatedAt: new Date() })
        .where(and(eq(shifts.id, here.id), ne(shifts.status, "cancelled"), ...stillThe(shifts, set, here)))
        .returning({ id: shifts.id });
      if (!changed.length) refuse("de dienst is hier net veranderd, start opnieuw");
      // Once more, now that the shift is locked: the office works on while the import runs.
      const standing = await tx
        .select({ chefId: placements.chefId })
        .from(placements)
        .where(and(eq(placements.shiftId, here.id), eq(placements.status, "confirmed")));
      const blocks = await placementBlocks(tx, here.id, standing.map((p) => p.chefId));
      for (const [chefId, found] of blocks) {
        const block = found.find((b) => (b.kind === "overlap" ? moved : set.headcount));
        if (block) refuse(`${chefName(chefId)}: ${block.label}`);
      }
      await rememberChange(tx, "shift", here.id, here.meta!, set);
      await recomputeShiftStatus(here.id, tx);
      await audit(tx, "shifts", here.id, { run: by, number, ...set }, only(set, here));
    });
    Object.assign(here, set);
    return ["changed", text];
  }

  async function placeRow({ number, line }: At, v: OldPlace): Promise<Answer> {
    const chef = who("chef", { number: v.chefNumber, name: v.chef });
    once("chefs", line, `${number} ${chef.id}`, `${chef.name} staat voor deze dienst ook al`);
    const shift = shiftOf(number) ?? refuse("deze dienst staat hier niet, dus de chef ook niet");
    const file = { chefRateCents: v.chefRateCents };
    const here = world.places.find((p) => p.shiftId === shift.id && p.chefId === chef.id);

    if (here) {
      if (!["confirmed", "completed"].includes(here.status)) {
        refuse(`${chef.name} staat hier niet als bevestigd op de dienst (${PLACE_STATUS[here.status]}). Kies zelf wat klopt`);
      }
      const agreed = here.chefRateCents ?? shift.chefRateCents;
      if (!here.meta && v.chefRateCents !== null && v.chefRateCents !== agreed) {
        refuse(`${chef.name} is hier los van deze import bevestigd, met cheftarief ${euro(agreed)}. In het bestand staat ${euro(v.chefRateCents)}`);
      }
      const set = here.meta ? changesIn(file, here.meta.values, here) : {};
      if (Object.keys(set).length === 0) return ["same", chef.name];
      const text = `${chef.name}: ${describe(set, here)}`;
      if (shift.startsAt <= now) refuse(`de dienst is al begonnen of voorbij, pas hem hier met de hand aan: ${text}`);
      await write(async (tx, by) => {
        const changed = await tx
          .update(placements)
          .set({ ...set, updatedAt: new Date() })
          .where(and(eq(placements.id, here.id), eq(placements.status, here.status), ...stillThe(placements, set, here)))
          .returning({ id: placements.id });
        if (!changed.length) refuse("de plaatsing is hier net veranderd, start opnieuw");
        await rememberChange(tx, "placement", here.id, here.meta!, set);
        await audit(tx, "placements", here.id, { run: by, number, ...set }, only(set, here));
      });
      Object.assign(here, set);
      return ["changed", text];
    }

    if (shift.status === "cancelled") refuse("de dienst is hier geannuleerd");
    // What stands here can then be another time or client than this chef agreed to.
    if (rows.find((r) => r.file === "diensten" && r.number === number)?.outcome === "skipped") {
      refuse("de dienst zelf is overgeslagen, los dat eerst op");
    }
    if (shift.startsAt <= now) refuse(STARTED);
    full(shift);
    busy(chef.id, shift.id, shift.startsAt, shift.endsAt);
    const place: Place = { ...file, id: crypto.randomUUID(), shiftId: shift.id, chefId: chef.id, status: "confirmed" };
    await write(async (tx, by) => {
      await lockForPlacement(tx, { chefId: chef.id, shiftId: shift.id });
      const blocks = (await placementBlocks(tx, shift.id, [chef.id])).get(chef.id);
      if (blocks) refuse(`${chef.name}: ${blocks.map((b) => b.label).join("; ")}`);
      await insertPlace(tx, place, shift, number, v.chefNumber, by);
      await linkNumber(tx, "chef", chef, v.chefNumber, by);
      if ((await recomputeShiftStatus(shift.id, tx)) === "cancelled") refuse("de dienst is hier geannuleerd");
    });
    world.places.push(place);
    return ["new", `${chef.name} bevestigd bij ${clientOf.get(shift.clientId)?.companyName}, ${when(shift.startsAt, shift.endsAt)}`];
  }

  async function insertPlace(tx: TxConn, place: Place, shift: Shift, number: string, chefNumber: string, by: string, completedAt?: Date) {
    const { id, shiftId, chefId, status, chefRateCents } = place;
    // `confirmedAt` must be there: a cancelled shift tells the chefs who have one. The moment the
    // shift came in, because a later one would count as time it took to find a chef.
    await tx.insert(placements).values({ id, shiftId, chefId, status, chefRateCents, confirmedAt: shift.createdAt, completedAt });
    place.meta = { run: by, values: { chefRateCents } };
    await remember(tx, "placement", id, `${number}/${chefNumber || chefId}`, place.meta);
    await audit(tx, "placements", id, { run: by, number, status });
  }

  async function hoursRow({ number, line }: At, v: OldHours): Promise<Answer> {
    const day = when(v.startedAt, v.endedAt);
    if (v.done.length) refuse(alreadyDone(number, v, day));
    if (v.endedAt > now) refuse(`${day} is nog niet voorbij, dus nog niet gewerkt`);
    const chef = who("chef", { number: v.chefNumber, name: v.chef });
    once("uren", line, `${number} ${chef.id}`, `${chef.name} staat voor deze dienst ook al`);
    const client = v.client || v.clientNumber ? who("client", { number: v.clientNumber, name: v.client }) : null;

    const known = shiftOf(number);
    if (known) {
      if (client && client.id !== known.clientId) refuse(`de dienst staat hier bij een andere klant dan ${client.name}`);
      if (known.status === "cancelled") refuse("de dienst is hier geannuleerd");
      if (known.startsAt > now || Math.abs(+known.startsAt - +v.startedAt) > 12 * HOUR) {
        refuse(`de dienst is hier op een ander moment: ${when(known.startsAt, known.endsAt)}`);
      }
    } else if (!client || !v.roleNeeded) {
      refuse("deze dienst staat hier niet: vul ook klant en functie in, dan wordt hij gemaakt");
    }
    const at = clientOf.get(known?.clientId ?? client!.id) ?? refuse("de klant van deze dienst is hier verwijderd");
    const shift: Shift = known ?? {
      id: crypto.randomUUID(), number, clientId: at.id, startsAt: v.startedAt, endsAt: v.endedAt, roleNeeded: v.roleNeeded!,
      headcount: 1, clientRateCents: v.clientRateCents, chefRateCents: v.chefRateCents,
      city: at.city, location: at.shiftAddress ?? at.address, status: "open", createdAt: new Date(),
      meta: { run: "", values: {}, madeFrom: "hours" },
    };
    /** The old system gave no plan for such a shift: it is as long as the hours on it. */
    const fromHours = shift.meta?.madeFrom === "hours";

    const place = world.places.find((p) => p.shiftId === shift.id && p.chefId === chef.id);
    const here = place?.hours;
    const file = {
      startedAt: v.startedAt, endedAt: v.endedAt, breakMinutes: v.breakMinutes,
      chefRateCents: v.chefRateCents, clientRateCents: v.clientRateCents,
    };
    if (place && !["confirmed", "completed"].includes(place.status)) {
      refuse(`${chef.name} staat hier niet als bevestigd op de dienst (${PLACE_STATUS[place.status]}). Kies zelf wat klopt`);
    }
    if (here?.meta) {
      const set = changesIn(file, here.meta.values, here);
      if (Object.keys(set).length === 0) return ["same", chef.name];
      const text = `${chef.name}: ${describe(set, here)}`;
      if (here.status !== "submitted") refuse(`de uren zijn hier al verder ("${humanStatus(here.status)}"), in het bestand veranderd: ${text}`);
      // Counted from what will stand here: a break that the office corrected stays corrected.
      const row = { ...set, workedMinutes: minutesWorked({ ...here, ...set }) };
      if (row.workedMinutes <= 0) refuse(`met wat hier al veranderd is blijft er geen gewerkte tijd over: ${text}`);
      const next: Hours = { ...here, ...row };
      busy(chef.id, shift.id, next.startedAt, next.endedAt);
      await write(async (tx, by) => {
        const changed = await tx
          .update(shiftHours)
          .set({ ...row, updatedAt: new Date() })
          .where(and(eq(shiftHours.id, here.id), eq(shiftHours.status, "submitted"), ...stillThe(shiftHours, row, here)))
          .returning({ id: shiftHours.id });
        if (!changed.length) refuse("de uren zijn hier net veranderd, start opnieuw");
        await rememberChange(tx, "shift_hours", here.id, here.meta!, set);
        await audit(tx, "shift_hours", here.id, { run: by, number, ...row }, only(row, here));
        if (fromHours) await fitShift(tx, shift, next, by);
      });
      Object.assign(here, row);
      if (fromHours) Object.assign(shift, frame(hoursOn(shift)));
      return ["changed", text];
    }
    if (here && here.status !== "draft") {
      refuse(`${chef.name} heeft hier al uren voor deze dienst ("${humanStatus(here.status)}"), los van deze import. Vergelijk ze zelf`);
    }

    if (!place && !fromHours) full(shift);
    busy(chef.id, shift.id, v.startedAt, v.endedAt);
    const chefRateCents = v.chefRateCents ?? place?.chefRateCents ?? shift.chefRateCents ?? 0;
    const clientRateCents = v.clientRateCents ?? shift.clientRateCents ?? 0;
    const hours: Hours = {
      ...file, id: here?.id ?? crypto.randomUUID(), chefRateCents, clientRateCents,
      workedMinutes: v.workedMinutes, status: "submitted",
    };
    const target: Place = place ?? { id: crypto.randomUUID(), shiftId: shift.id, chefId: chef.id, status: "completed", chefRateCents: v.chefRateCents };
    await write(async (tx, by) => {
      if (!known) await insertShift(tx, shift, by);
      await lockForPlacement(tx, { chefId: chef.id, shiftId: shift.id });
      if (!place) await insertPlace(tx, target, shift, number, v.chefNumber, by, v.endedAt);
      else {
        const finished = await tx
          .update(placements)
          .set({ status: "completed", completedAt: v.endedAt, updatedAt: new Date() })
          .where(and(eq(placements.id, place.id), inArray(placements.status, ["confirmed", "completed"])))
          .returning({ id: placements.id });
        if (!finished.length) refuse("de plaatsing is hier net veranderd, start opnieuw");
      }
      const values = { ...file, chefRateCents, clientRateCents };
      const row = { ...values, workedMinutes: v.workedMinutes, status: "submitted" as const };
      if (here) {
        const filled = await tx
          .update(shiftHours)
          .set({ ...row, updatedAt: new Date() })
          .where(and(eq(shiftHours.id, here.id), eq(shiftHours.status, "draft")))
          .returning({ id: shiftHours.id });
        if (!filled.length) refuse("de uren zijn hier net ingediend, start opnieuw");
      } else {
        await tx
          .insert(shiftHours)
          .values({ id: hours.id, placementId: target.id, shiftId: shift.id, chefId: chef.id, clientId: at.id, ...row });
      }
      const draft = here && only(row, here);
      hours.meta = { run: by, values, draft, wasConfirmed: place?.status === "confirmed" };
      await remember(tx, "shift_hours", hours.id, `${number}/${v.chefNumber || chef.id}`, hours.meta);
      await audit(tx, "shift_hours", hours.id, { run: by, number, ...row }, draft);
      if (client) await linkNumber(tx, "client", client, v.clientNumber, by);
      await linkNumber(tx, "chef", chef, v.chefNumber, by);
      if (known && fromHours) await fitShift(tx, shift, hours, by);
      await recomputeShiftStatus(shift.id, tx);
    });
    if (!known) world.shifts.push(shift);
    if (!place) world.places.push(target);
    Object.assign(target, { status: "completed", hours });
    if (fromHours) Object.assign(shift, frame(hoursOn(shift)));
    const text = `${chef.name} bij ${at.companyName}, ${day}, ${v.breakMinutes} min pauze, ${(v.workedMinutes / 60).toFixed(2).replace(".", ",")} uur, klant ${euro(clientRateCents)}, chef ${euro(chefRateCents)}`;
    const missing = !chefRateCents || !clientRateCents ? ". Er ontbreekt een tarief: zonder kan niemand deze uren goedkeuren" : "";
    return [here ? "changed" : "new", `${here ? "concept ingevuld: " : ""}${text}${missing}`];
  }

  const hoursOn = (shift: Shift) =>
    world.places.flatMap((p) => (p.shiftId === shift.id && p.hours && p.hours.status !== "void" ? [p.hours] : []));
  /** A shift that only exists because of its hours is exactly as long, and asks for exactly those chefs. */
  const frame = (hours: Hours[]) => ({
    startsAt: new Date(Math.min(...hours.map((h) => +h.startedAt))),
    endsAt: new Date(Math.max(...hours.map((h) => +h.endedAt))),
    headcount: hours.length,
  });
  const fitShift = async (tx: TxConn, shift: Shift, hours: Hours, by: string) => {
    const size = frame([hours, ...hoursOn(shift).filter((h) => h.id !== hours.id)]);
    const before = only(size, shift);
    if (Object.entries(size).every(([key, value]) => same(value, before[key]))) return;
    await tx.update(shifts).set({ ...size, updatedAt: new Date() }).where(eq(shifts.id, shift.id));
    await rememberChange(tx, "shift", shift.id, shift.meta!, size);
    await audit(tx, "shifts", shift.id, { run: by, number: shift.number, ...size }, before);
  };

  /** Hours the old system finished. A row for them here would be billed and paid a second time. */
  function alreadyDone(number: string, v: OldHours, day: string): string {
    const why = `${day} is in het oude systeem al ${v.done.join(" en ")}. ${
      beforeCutover(v.startedAt) ? "Van voor de overstap: dat blijft daar" : "Van na de overstap: zoek uit welk systeem betaalt"
    }`;
    const chef = match.chef({ number: v.chefNumber, name: v.chef });
    const place = world.places.find((p) => p.shiftId === shiftOf(number)?.id && "id" in chef && p.chefId === chef.id);
    if (!place?.hours || place.hours.status === "void") return why;
    return `${why}. LET OP: hier staan ook uren ("${humanStatus(place.hours.status)}"). Laat die vervallen, anders wordt er twee keer betaald`;
  }

  const rows: ImportRow[] = [];
  async function each<T>(file: ImportRow["file"], from: FileRow<T>[], handle: (at: At, value: T) => Promise<Answer>) {
    for (const row of from) {
      let answer: Answer;
      try {
        if (row.problem !== undefined) refuse(row.problem);
        answer = await handle(row, row.value);
      } catch (e) {
        answer = ["skipped", e instanceof Refused ? e.message : `opslaan lukte niet: ${(e as Error).message}`];
      }
      rows.push({ file, line: row.line, number: row.number, outcome: answer[0], text: answer[1] });
    }
  }
  await each("diensten", files.shifts, shiftRow);
  await each("chefs", files.places, placeRow);
  await each("uren", files.hours, hoursRow);

  return {
    run,
    rows,
    byName: [...byName],
    unknown: [...unknown],
    unusedColumns: Object.values(read).flatMap((f) => f?.unusedColumns ?? []),
  };
}

const STARTED = "de dienst is al begonnen of voorbij. Zijn de uren nog open, zet ze dan in het urenbestand";

type At = { line: number; number: string };
type Answer = [ImportRow["outcome"], string];

const PLACE_STATUS: Record<Place["status"], string> = {
  draft: "concept",
  proposed: "voorgesteld",
  accepted: "akkoord, nog niet bevestigd",
  rejected: "afgewezen",
  confirmed: "bevestigd",
  cancelled: "geannuleerd",
  no_show: "niet gekomen",
  completed: "gewerkt",
};

/** The part of `row` that `set` is about: the old values. */
const only = (set: object, row: object) =>
  Object.fromEntries(Object.keys(set).map((key) => [key, (row as Record<string, unknown>)[key]]));

/** For an UPDATE: only when nobody changed these values since we read them. */
const stillThe = (table: typeof shifts | typeof placements | typeof shiftHours, set: object, here: object) =>
  Object.entries(only(set, here)).map(
    ([key, value]) => {
      const column = (table as unknown as Record<string, typeof shifts.id>)[key];
      return sql`${column} is not distinct from ${sql.param(value, column)}`;
    },
  );
