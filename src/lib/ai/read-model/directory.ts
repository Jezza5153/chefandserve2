/**
 * Directory read-model — the assistant's lookup over chefs + clients.
 *
 * Read-only, and it deliberately returns ONLY safe display fields. It NEVER selects the
 * encrypted PII columns (bsn/iban/id-number) or financial identifiers — those must not
 * reach the LLM. Soft-deleted (AVG-erased) rows are excluded.
 *
 * ⚠️ ARRAY COLUMNS. `segments`, `skill_tags`, `languages` and `owner_tags` are `text[]`.
 * Postgres has NO implicit cast from text[] to text, so `ilike(chefs.segments, …)` raises
 * `operator does not exist: text[] ~~* unknown` and takes the WHOLE query down with it.
 * That bug shipped: `chefs.find` failed on every non-empty query in production (audit_log:
 * 11 failures to 2 successes over 60 days) while the tool-routing eval stayed green,
 * because that eval never executes a tool. Always go through `arrayText()` below, and keep
 * scripts/smoke-chefs-find.ts green — it RUNS the query.
 */
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, notInArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";

import { PLACEMENT_STATUS_NL } from "@/lib/ai/read-model/shift-detail";
import { db } from "@/lib/db/client";
import {
  chefAvailability,
  chefs,
  clients,
  placements,
  shifts,
  vakniveauEnum,
  type chefStatusEnum,
  type clientStatusEnum,
  type segmentEnum,
} from "@/lib/db/schema";
import { guessNames } from "@/lib/domain/name-guess";
import { countAll } from "@/lib/domain/part-of-list";
import { plainColumn, plainWords, textArray } from "@/lib/domain/plain-text";
import { formatShiftRole } from "@/lib/labels";
import { CHEF_AVERAGE_MIN_COUNT } from "@/lib/rating-tags";

/**
 * Display cap. 25 keeps an assistant tool-result readable and cheap.
 *
 * `max` exists for the one caller that must NOT be capped: the group-message preview shows
 * who is about to be messaged, and a silently truncated list there means someone believes
 * they reached the whole group when they reached the first 25 of it.
 */
const clampLimit = (n: number | undefined, max = 25): number => Math.min(Math.max(n ?? 10, 1), max);

/** A text[] column flattened for substring search. See the array warning above. */
const arrayText = (col: unknown): SQL => sql`array_to_string(coalesce(${col}, '{}'), ' ')`;

/* ----- looking for what somebody typed ---------------------------------------- */

/**
 * One typed word. It may stand anywhere, and it may be two words here: "annemarie" is Anne-Marie,
 * "vandenberg" is Van den Berg. Then it starts where a word starts, because Anne van Dijk is not
 * called Eva. One or two letters are always the start of a word: the J of J. Jansen.
 */
function wordPattern(word: string): string {
  if (word === "vd") return "\\mv(an)?[-./ ]*d";
  const inParts = `\\m${[...word].join("[-'’. ]?")}`;
  return word.length < 3 ? inParts : `${word}|${inParts}`;
}

/** The furthest a hit can be: no word of it is in the name. */
const ELSEWHERE = 3;

/**
 * Every word has to stand somewhere, in any order and without accents. `names` are the columns with a
 * name: who is called that comes before who has the word in another field.
 */
function wordSearch(names: SQLWrapper[], others: SQLWrapper[]) {
  const called = plainColumn(sql`concat_ws(' ', ${sql.join(names, sql`, `)})`);
  const all = plainColumn(sql`concat_ws(' ', ${sql.join([...names, ...others], sql`, `)})`);
  return (words: string[] | null): { found: SQL | undefined; nearest: SQL<number> } => {
    // With its type: a bare 0 in ORDER BY is the number of a column.
    if (!words?.length) return { found: words ? sql`false` : undefined, nearest: sql<number>`0::int` };
    const parts = textArray(words.map(wordPattern));
    const whole = textArray(words.map((word) => `\\m${word}\\M`));
    return {
      found: sql`${all} ~ all(${parts})`,
      nearest: sql<number>`case when ${called} ~ all(${whole}) then 0 when ${called} ~ all(${parts}) then 1
        when ${called} ~ any(${parts}) then 2 else ${ELSEWHERE}::int end`,
    };
  };
}

/** Null: nothing was typed, so everybody. "v.d." and "v/d" are "vd", short for "van der" and "van den". */
const typedWords = (q: string | undefined): string[] | null =>
  q?.trim() ? plainWords(q.replace(/\bv[./ ]*d\b/gi, "vd")) : null;

/** Somebody who may be meant. Without an id: only a yes of the person who asked makes this the right one. */
export type NameGuess<Status> = { name: string; city: string | null; status: Status };
type ChefStatus = (typeof chefStatusEnum.enumValues)[number];
type ClientStatus = (typeof clientStatusEnum.enumValues)[number];

/** The roles somebody means with a word: "sous chef", "Sous-chef" and "sous_chef" are the same. */
const rolesLike = (word: string) => {
  const plain = (text: string) => text.toLowerCase().replace(/[\s_-]/g, "");
  const meant = plain(word);
  if (!meant) return [];
  return vakniveauEnum.enumValues.filter((role) => [role, formatShiftRole(role)].some((name) => plain(name).includes(meant)));
};

export type ChefHit = {
  id: string;
  fullName: string;
  vakniveau: string | null;
  segments: string[] | null;
  skillTags: string[] | null;
  languages: string[] | null;
  specialties: string | null;
  recentVenues: string | null;
  city: string | null;
  yearsExperience: number | null;
  hourlyRateMinCents: number | null;
  averageRating: string | null;
  ratingCount: number | null;
  status: string;
  // NB: contact details (email/phone) intentionally NOT exposed to the AI directory —
  // routing only needs id/name/city/segment. Use chefs.work_summary for the track record
  // and chefs.reachability for contact details. (AVG data-minimisation.)
};

export type FindChefsInput = {
  /** Free text over name, city, specialties, recent venues, notes and the tag arrays. */
  q?: string;
  /** For somebody who may not read the notes of a chef (`chefs.write`): `q` does not look in them. */
  withoutNotes?: boolean;
  city?: string;
  vakniveau?: string;
  segment?: string;
  /** Curated keys from src/lib/domain/skill-tags.ts — matches a chef holding ANY of them. */
  skillTags?: string[];
  /** Case-insensitive, matches any entry of the chef's languages array. */
  language?: string;
  /** The chef's own minimum must be at or under this to count as affordable. */
  maxRateCents?: number;
  minRating?: number;
  /** ISO date. Excludes chefs who explicitly blocked that day ("no row" = available). */
  availableOn?: string;
  /** Include archived/inactive chefs. Default false — they must not rank as live ones. */
  includeInactive?: boolean;
  limit?: number;
  /**
   * Raise the display cap. Only for callers that need the COMPLETE set rather than a
   * readable sample — currently just the group-message preview. Everything else should
   * keep the default so tool results stay small.
   */
  maxLimit?: number;
};

/**
 * `notes` carries any requested filter this query could NOT honour, so the assistant can
 * say "ik kon niet filteren op X" instead of returning a confidently wrong set. A silently
 * dropped constraint is worse than no answer — it looks like an answer.
 */
export type FindChefsResult = {
  chefs: ChefHit[];
  /** How many chefs there are without the limit. */
  totalMatched: number;
  notes: string[];
  /** Only when nobody was found: names that look like what was typed, of chefs who left too. */
  guesses: NameGuess<ChefStatus>[];
  /** Nobody is called what was typed: these chefs have it in their profile or in the notes. */
  elsewhere: boolean;
};

const CHEF_PROFILE = [
  chefs.city,
  chefs.specialties,
  chefs.recentVenues,
  arrayText(chefs.segments),
  arrayText(chefs.skillTags),
  arrayText(chefs.languages),
  arrayText(chefs.ownerTags),
];
/**
 * MATCH-only on the notes blob (oude-systeem kennis: venues, tarieven, talen, vervoer). The notes text
 * itself is deliberately NOT in the returned row — this tool serves all portals' routing; the content
 * stays owner-surface-only. A match tells something about the note too, hence the search without them.
 */
const chefSearch = wordSearch([chefs.fullName], [...CHEF_PROFILE, chefs.notes]);
const profileSearch = wordSearch([chefs.fullName], CHEF_PROFILE);

export async function findChefs(opts: FindChefsInput): Promise<FindChefsResult> {
  const where: SQL[] = [isNull(chefs.deletedAt)];
  const notes: string[] = [];

  if (!opts.includeInactive) where.push(sql`${chefs.status} in ('active', 'onboarding')`);

  if (opts.city?.trim()) where.push(ilike(chefs.city, `%${opts.city.trim()}%`));
  if (opts.vakniveau?.trim()) where.push(sql`${chefs.vakniveau} = ${opts.vakniveau.trim()}`);
  if (opts.segment?.trim()) where.push(sql`${opts.segment.trim()} = ANY(${chefs.segments})`);

  const tags = opts.skillTags?.filter(Boolean) ?? [];
  if (tags.length) {
    // Bind each element separately. Passing the JS array straight in makes drizzle emit a
    // record — "malformed array literal" for one tag, "cannot cast type record to text[]"
    // for several.
    const arr = sql`array[${sql.join(tags.map((t) => sql`${t}`), sql`, `)}]::text[]`;
    where.push(sql`${chefs.skillTags} && ${arr}`);
  }

  if (opts.language?.trim()) {
    // The array is unnormalised ("NL" / "nl" / "Nederlands" all occur), so: substring,
    // case-insensitive, over each element.
    const lang = `%${opts.language.trim()}%`;
    where.push(
      sql`exists (select 1 from unnest(coalesce(${chefs.languages}, '{}')) l where l ilike ${lang})`,
    );
  }

  if (typeof opts.maxRateCents === "number") {
    // A chef with no rate on file is NOT silently affordable — exclude and say so.
    where.push(
      sql`${chefs.hourlyRateMinCents} is not null and ${chefs.hourlyRateMinCents} <= ${opts.maxRateCents}`,
    );
    notes.push("Chefs zonder tarief in het profiel vallen buiten dit filter.");
  }

  if (typeof opts.minRating === "number" && opts.minRating > 0) {
    where.push(sql`${chefs.averageRating} >= ${opts.minRating}`);
  }

  if (opts.availableOn) {
    const day = opts.availableOn.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      // "No row = available", so this can only exclude an EXPLICIT block — it can never
      // confirm someone is genuinely free. Say that out loud rather than implying certainty.
      where.push(sql`not exists (
        select 1 from ${chefAvailability}
        where ${chefAvailability.chefId} = ${chefs.id}
          and ${chefAvailability.date} = ${day}::date
          and ${chefAvailability.available} = false
      )`);
      notes.push(
        "Beschikbaarheid sluit alleen chefs uit die die dag zélf geblokkeerd hebben — geen blokkade betekent 'niet bekend', niet 'zeker vrij'.",
      );
    } else {
      notes.push(`Kon niet filteren op beschikbaarheid: "${opts.availableOn}" is geen geldige datum.`);
    }
  }

  const typed = (opts.withoutNotes ? profileSearch : chefSearch)(typedWords(opts.q));
  if (typed.found) where.push(typed.found);
  const hit = {
    id: chefs.id,
    fullName: chefs.fullName,
    vakniveau: chefs.vakniveau,
    segments: chefs.segments,
    skillTags: chefs.skillTags,
    languages: chefs.languages,
    specialties: chefs.specialties,
    recentVenues: chefs.recentVenues,
    city: chefs.city,
    yearsExperience: chefs.yearsExperience,
    hourlyRateMinCents: chefs.hourlyRateMinCents,
    averageRating: chefs.averageRating,
    ratingCount: chefs.ratingCount,
    status: chefs.status,
  };
  const rows = await db
    .select({ hit, nearest: typed.nearest, total: countAll })
    .from(chefs)
    .where(and(...where))
    .orderBy(
      typed.nearest,
      // Volume before average: a single 5.0 must not outrank a 4.8 earned over 40 shifts.
      sql`case when ${chefs.ratingCount} >= ${CHEF_AVERAGE_MIN_COUNT} then 0 else 1 end`,
      sql`${chefs.averageRating} desc nulls last`,
      desc(chefs.ratingCount),
      chefs.fullName,
      chefs.id, // the same query gives the same order
    )
    .limit(clampLimit(opts.limit, opts.maxLimit));
  const found = rows.map((row) => row.hit);
  const totalMatched = rows[0]?.total ?? 0;
  const elsewhere = rows[0]?.nearest === ELSEWHERE;
  if (!opts.q?.trim() || (rows.length && !elsewhere)) return { chefs: found, totalMatched, notes, guesses: [], elsewhere };

  const known = await db
    .select({ name: chefs.fullName, city: chefs.city, status: chefs.status })
    .from(chefs)
    .where(isNull(chefs.deletedAt))
    .orderBy(chefs.fullName, chefs.id);
  const guesses = guessNames(opts.q, known.map((chef) => ({ value: chef, name: chef.name })));
  if (!found.length) return { chefs: [], totalMatched, notes, guesses, elsewhere };
  if (guesses.length) notes.push(`Geen van deze chefs heet zo. De naam lijkt wel op: ${guesses.map((chef) => chef.name).join(", ")}.`);
  return { chefs: found, totalMatched, notes, guesses: [], elsewhere };
}

export type ClientHit = {
  id: string;
  companyName: string;
  contactName: string | null;
  city: string | null;
  segment: string | null;
  clientType: string | null;
  status: string;
  // Contact details intentionally NOT exposed to the AI directory (AVG); use
  // clients.health / clients.reachability for deeper detail.
};

export type FindClientsInput = {
  /** Free text over company name, contact person and city. */
  q?: string;
  segment?: (typeof segmentEnum.enumValues)[number];
  /** A value of CLIENT_TYPE_OPTIONS. */
  clientType?: string;
  status?: ClientStatus;
  /** For somebody who plans but may not open a client (`clients.read`): the name and the town, nothing else. */
  nameOnly?: boolean;
  limit?: number;
};

const clientSearch = wordSearch([clients.companyName, clients.contactName], [clients.city]);
const clientNameSearch = wordSearch([clients.companyName], [clients.city]);

type ClientName = Pick<ClientHit, "id" | "companyName" | "city">;

/** `guesses`: only when nothing was found, names that look like what was typed. */
export async function findClients(
  opts: FindClientsInput,
): Promise<{ clients: (ClientHit | ClientName)[]; totalMatched: number; guesses: NameGuess<ClientStatus>[] }> {
  const typed = (opts.nameOnly ? clientNameSearch : clientSearch)(typedWords(opts.q));
  const rows = await db
    .select({
      id: clients.id,
      companyName: clients.companyName,
      contactName: clients.contactName,
      city: clients.city,
      segment: clients.segment,
      clientType: clients.clientType,
      status: clients.status,
      total: countAll,
    })
    .from(clients)
    .where(
      and(
        isNull(clients.deletedAt),
        opts.segment && eq(clients.segment, opts.segment),
        opts.clientType ? eq(clients.clientType, opts.clientType) : undefined,
        opts.status && eq(clients.status, opts.status),
        typed.found,
      ),
    )
    .orderBy(typed.nearest, clients.companyName, clients.id)
    .limit(clampLimit(opts.limit));
  if (rows.length || !opts.q?.trim()) {
    const found = rows.map(({ total: _, ...hit }) =>
      opts.nameOnly ? { id: hit.id, companyName: hit.companyName, city: hit.city } : hit,
    );
    return { clients: found, totalMatched: rows[0]?.total ?? 0, guesses: [] };
  }

  const known = await db
    .select({ name: clients.companyName, contactName: clients.contactName, city: clients.city, status: clients.status })
    .from(clients)
    .where(isNull(clients.deletedAt))
    .orderBy(clients.companyName, clients.id);
  const q = opts.q;
  const looksLike = (name: string) => guessNames(q, [{ value: name, name }]).length > 0;
  const guesses = guessNames(
    q,
    known.flatMap((client) =>
      [client.name, opts.nameOnly ? null : client.contactName].flatMap((name) => (name ? [{ value: client, name }] : [])),
    ),
  ).map(({ contactName, ...client }) =>
    contactName && !looksLike(client.name) ? { ...client, name: `${contactName} van ${client.name}` } : client,
  );
  return { clients: [], totalMatched: 0, guesses };
}

export type ShiftStatus = "request" | "open" | "filled" | "completed" | "cancelled";

export type ShiftHit = {
  id: string;
  clientId: string;
  client: string | null;
  roleNeeded: string;
  startsAt: Date;
  endsAt: Date;
  location: string | null;
  city: string | null;
  headcount: number;
  status: string;
  /** Only with `chefId`: that chef on this shift. */
  placementId?: string;
  chefStatus?: string;
};

export async function findShifts(opts: {
  q?: string;
  status?: ShiftStatus;
  /** ISO date (YYYY-MM-DD), inclusive — shifts starting on/after this Amsterdam day. */
  from?: string;
  /** ISO date (YYYY-MM-DD), inclusive — shifts starting on/before this Amsterdam day. */
  to?: string;
  /** Only the shifts this chef is asked for or stands on. An offer that was refused or withdrawn is no shift of his. */
  chefId?: string;
  clientId?: string;
  limit?: number;
}): Promise<{ shifts: ShiftHit[]; totalMatched: number }> {
  const q = opts.q?.trim();
  const like = q ? `%${q}%` : null;
  const conds: SQL[] = [];
  if (opts.status) conds.push(eq(shifts.status, opts.status));
  if (opts.clientId) conds.push(eq(shifts.clientId, opts.clientId));
  // Date questions were the largest "confidently wrong" class: without a range this
  // returned the 25 furthest-future shifts and the model picked plausible rows out of
  // them. from/to filter on the AMSTERDAM calendar day of startsAt.
  const dayOk = (d?: string) => d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (dayOk(opts.from)) {
    conds.push(sql`(${shifts.startsAt} at time zone 'Europe/Amsterdam')::date >= ${opts.from}::date`);
  }
  if (dayOk(opts.to)) {
    conds.push(sql`(${shifts.startsAt} at time zone 'Europe/Amsterdam')::date <= ${opts.to}::date`);
  }
  if (like) {
    const m = or(
      ilike(clients.companyName, like),
      inArray(shifts.roleNeeded, rolesLike(q!)),
      ilike(shifts.location, like),
      ilike(shifts.city, like),
    );
    if (m) conds.push(m);
  }

  const rows = await db
    .select({
      id: shifts.id,
      clientId: shifts.clientId,
      client: clients.companyName,
      roleNeeded: shifts.roleNeeded,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      location: shifts.location,
      city: shifts.city,
      headcount: shifts.headcount,
      status: shifts.status,
      placementId: placements.id,
      placementStatus: placements.status,
      total: countAll,
    })
    .from(shifts)
    .leftJoin(clients, eq(shifts.clientId, clients.id))
    .leftJoin(
      placements,
      opts.chefId
        ? and(eq(placements.shiftId, shifts.id), eq(placements.chefId, opts.chefId), notInArray(placements.status, ["rejected", "cancelled"]))
        : sql`false`,
    )
    .where(and(...conds, opts.chefId ? isNotNull(placements.id) : undefined))
    // A future range reads chronologically; the no-range default stays newest-first.
    .orderBy(dayOk(opts.from) ? asc(shifts.startsAt) : desc(shifts.startsAt), shifts.id)
    .limit(clampLimit(opts.limit));

  return {
    shifts: rows.map(({ total: _, placementId, placementStatus, ...shift }) => ({
      ...shift,
      ...(placementId && placementStatus ? { placementId, chefStatus: PLACEMENT_STATUS_NL[placementStatus] } : {}),
    })),
    totalMatched: rows[0]?.total ?? 0,
  };
}
