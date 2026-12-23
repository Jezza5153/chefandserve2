/**
 * What the office can change about a shift, what of it a chef said yes to, and how a change reads.
 * Nothing here writes: `updateShift` in `shifts.ts` does.
 */
import type { PlacementTerms, shifts } from "@/lib/db/schema";
import { shiftAddress } from "@/lib/domain/chef-today";
import { formatDutchDateTime, formatDutchRange } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { formatSegment, formatShiftRole } from "@/lib/labels";

/** The choices of two fields that are plain text in the database. */
export const SHIFT_CHOICES = {
  soloOrTeam: { solo: "solo", team: "in een team" },
  serviceStyle: { prep: "voorbereiding", live: "live cooking", buffet: "buffet", fine_dining: "fine dining" },
} as const;

export const SHIFT_FIELD_LABELS = {
  startsAt: "starttijd",
  endsAt: "eindtijd",
  roleNeeded: "rol",
  headcount: "aantal personen",
  city: "stad",
  location: "adres",
  clientRateCents: "tarief klant",
  chefRateCents: "tarief chef",
  segment: "segment",
  clientReference: "ordernummer klant",
  dressCode: "kledingeis",
  languageRequired: "taal",
  minExperience: "minimale ervaring",
  kitchenType: "keukentype",
  soloOrTeam: "solo of team",
  serviceStyle: "servicestijl",
  parkingAvailable: "parkeren",
  mealIncluded: "maaltijd",
  startFlexible: "flexibele start",
  chefVisibleNotes: "notitie voor de chef",
  notes: "notitie voor kantoor",
} as const satisfies Partial<Record<keyof ShiftRow, string>>;

type ShiftRow = typeof shifts.$inferSelect;
export type ShiftField = keyof typeof SHIFT_FIELD_LABELS;
export type ShiftFields = Pick<ShiftRow, ShiftField>;
export const SHIFT_FIELDS = Object.keys(SHIFT_FIELD_LABELS) as ShiftField[];

export type ShiftChange = { field: ShiftField; was: ShiftFields[ShiftField]; now: ShiftFields[ShiftField] };

/** Free text about people: the log says that it changed, not what it said. */
export const NOT_IN_THE_LOG: ShiftField[] = ["notes", "chefVisibleNotes"];

/** Without what makes no difference: a browser sends its own line ends, and an empty text is no text. */
function plain<T>(field: ShiftField, value: T): T | null {
  if (typeof value === "string") return (value.replace(/\r\n?/g, "\n").trim() as T) || null;
  // No rate at all is sometimes stored as 0.
  return (field === "clientRateCents" || field === "chefRateCents") && value === 0 ? null : value;
}
const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value);

/** Only what is really different. A key that is not in `set` stays as it is. */
export function shiftChanges(shift: ShiftFields, set: Partial<ShiftFields>): ShiftChange[] {
  return SHIFT_FIELDS.flatMap((field) => {
    const given = set[field];
    if (given === undefined) return [];
    const now = plain(field, given);
    return comparable(now) === comparable(plain(field, shift[field])) ? [] : [{ field, was: shift[field], now }];
  });
}

function show(field: ShiftField, value: unknown): string {
  if (value === null || value === undefined || value === "") return "leeg";
  switch (field) {
    case "startsAt":
    case "endsAt":
      return formatDutchDateTime(new Date(value as string | Date), { weekday: "short", day: "numeric", month: "short" });
    case "roleNeeded":
      return formatShiftRole(String(value));
    case "segment":
      return formatSegment(String(value));
    case "clientRateCents":
    case "chefRateCents":
      return formatEuro(Number(value));
    case "minExperience":
      return `${String(value)} jaar`;
    case "soloOrTeam":
    case "serviceStyle":
      return (SHIFT_CHOICES[field] as Record<string, string>)[String(value)] ?? String(value);
    default:
      return typeof value === "boolean" ? (value ? "ja" : "nee") : String(value);
  }
}

/** For the office: "starttijd: was za 12 jun 10:00, is nu za 12 jun 11:00". Holds rates. */
export function changesInWords(changes: { field: ShiftField; was: unknown; now: unknown }[]): string[] {
  return changes.map(({ field, was, now }) =>
    NOT_IN_THE_LOG.includes(field)
      ? `${SHIFT_FIELD_LABELS[field]}: aangepast`
      : `${SHIFT_FIELD_LABELS[field]}: was ${show(field, was)}, is nu ${show(field, now)}`,
  );
}

/** For in the log, and back again. */
export function changesForLog(changes: ShiftChange[], side: "was" | "now"): Record<string, unknown> {
  return Object.fromEntries(changes.map((c) => [c.field, NOT_IN_THE_LOG.includes(c.field) ? "(tekst)" : c[side]]));
}
export function changesFromLog(row: { before: unknown; after: unknown }): { field: ShiftField; was: unknown; now: unknown }[] {
  const { before, after } = row as Record<"before" | "after", Record<string, unknown> | null>;
  return SHIFT_FIELDS.filter((field) => before && after && field in before && field in after).map((field) => ({
    field,
    was: before![field],
    now: after![field],
  }));
}

/* ----- what somebody else reads of it ---------------------------------------------- */

/** What a chef says yes to. `chefRateCents` is the rate of that chef, not of the shift. */
export type ShiftTerms = Pick<ShiftRow, "startsAt" | "endsAt" | "location" | "city" | "roleNeeded" | "chefRateCents">;
type Place = Parameters<typeof shiftAddress>[1];

export function termsFor(shift: ShiftTerms, ownRateCents: number | null): PlacementTerms {
  return {
    startsAt: shift.startsAt.toISOString(),
    endsAt: shift.endsAt.toISOString(),
    location: shift.location,
    city: shift.city,
    roleNeeded: shift.roleNeeded,
    chefRateCents: ownRateCents ?? shift.chefRateCents,
  };
}

/** "zaterdag 12 juni 2027, 10:00–18:00" */
export const whenInFull = (start: Date, end: Date, intlTag?: string): string =>
  formatDutchRange(start, end, { weekday: "long", day: "numeric", month: "long", year: "numeric" }, intlTag).replace(
    " · ",
    ", ",
  );

export type ChangedTerm = { what: "when" | "where" | "role" | "rate"; was: string | null; now: string | null };

/**
 * What is different for the chef, each as text. Empty when nothing is, also when the shift was
 * changed and put back. An address that only moved to another field is no change.
 */
export function changedTerms(was: PlacementTerms, now: PlacementTerms, client: Place, intlTag?: string): ChangedTerm[] {
  const when = ({ startsAt, endsAt }: PlacementTerms) =>
    startsAt && endsAt ? whenInFull(new Date(startsAt), new Date(endsAt), intlTag) : null;
  const where = ({ location = null, city = null }: PlacementTerms) => shiftAddress({ location, city }, client);
  const rate = ({ chefRateCents }: PlacementTerms) => (chefRateCents ? formatEuro(chefRateCents) : null);
  const role = ({ roleNeeded }: PlacementTerms) => (roleNeeded ? formatShiftRole(roleNeeded) : null);
  const moved = was.startsAt !== now.startsAt || was.endsAt !== now.endsAt;
  return [
    ...(moved ? [{ what: "when" as const, was: when(was), now: when(now) }] : []),
    { what: "where" as const, was: where(was), now: where(now) },
    { what: "role" as const, was: role(was), now: role(now) },
    { what: "rate" as const, was: rate(was), now: rate(now) },
  ].filter((term) => term.was !== term.now || (term.what === "when" && moved));
}

const LABEL = { when: "Tijd", where: "Adres", role: "Functie", rate: "Vergoeding per uur" };

/** For in a Dutch message: "Tijd: was …, wordt …." */
export const termsInWords = (changed: ChangedTerm[]): string[] =>
  changed.map(({ what, was, now }) => `${LABEL[what]}: was ${was ?? "nog niet bekend"}, wordt ${now ?? "nog niet bekend"}.`);

/** The lines for a client: time, place, role and how many chefs. Never a rate. */
export function changesForClient(
  was: ShiftTerms & { headcount: number },
  now: ShiftTerms & { headcount: number },
  client: Place,
): string[] {
  const seen = changedTerms(termsFor(was, null), termsFor(now, null), client).filter((term) => term.what !== "rate");
  return [
    ...termsInWords(seen),
    ...(was.headcount === now.headcount ? [] : [`Aantal chefs: was ${was.headcount}, wordt ${now.headcount}.`]),
  ];
}
