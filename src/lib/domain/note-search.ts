/**
 * Searching everything the office wrote down about chefs and clients: the notes, what came over from
 * the old system, contact moments, how a chef does at a client, and the messages at a placement.
 *
 * It needs no model and no index of meanings. Whoever asks gives other words for the same thing along
 * ("allergie", "noten", "dieet"), and every word is also found in its other Dutch forms.
 *
 * Nobody finds more than the own rights, and a source without its right is not searched at all: not a
 * note, not a count, not a hint that there is one. The notes about a chef ask the right of the page they
 * stand on, `chefs.write`. Somebody who was removed is never found.
 *
 * Not searched: the notes of a placement, the mailbox and the chats with the assistant.
 */
import { and, eq, isNotNull, isNull, ne, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";

import { redact } from "@/lib/ai/rag/redact";
import { db } from "@/lib/db/client";
import { chefs, clients, contactLogs, dossierNotes, matchIntel, placementComments, placements, shifts } from "@/lib/db/schema";
import { splitOldDossier } from "@/lib/domain/old-dossier";
import { plainColumn, plainText, plainWords } from "@/lib/domain/plain-text";

export type NoteHit = {
  /** Who it is about: a chef, a client, or "chef bij klant". */
  over: string;
  chefId?: string;
  clientId?: string;
  /** Day key of the note itself. Null: nobody knows. */
  datum: string | null;
  soort: string;
  /** The part around the words that were found, without phone numbers, mail addresses and accounts. */
  tekst: string;
};

export type NoteSearch = {
  /** One to six things to look for, each a word or a few words. */
  queries: string[];
  /** Only notes about this chef, or this client. With both: about either of them. */
  about?: { chefId?: string; clientId?: string };
  limit: number;
};

/** Characters of a note that are shown. */
const WINDOW = 300;
/** Words that stand in every sentence. They are no reason to find one. */
const EVERYWHERE = new Set(
  "wat wie waar hoe over van voor met een het de der den die dat deze dit onze ons bij aan heb hebben heeft is zijn en of op in te er we ze je ik genoteerd afgesproken weten weet".split(" "),
);
/** They count next to another word, "geen rijbewijs", and are no reason to find a note by themselves. */
const WITH_ANOTHER = new Set("geen niet meer wel ook nog alleen altijd kan moet mag wil".split(" "));

/* ----- the words --------------------------------------------------------------- */

/**
 * What the forms of a Dutch word share: one letter where one form has two, and no v or z, which turn
 * into f and s at the end. So "parkeren" and "parkeergarage", "huis" and "verhuizen". The database does
 * the same with the text it looks in.
 */
const bare = (plain: string) => plain.replace(/([a-z])\1/g, "$1").replace(/v/g, "f").replace(/z/g, "s");
const bareColumn = (plain: SQL) => sql`translate(regexp_replace(${plain}, '([a-z])\\1', '\\1', 'g'), 'vz', 'fs')`;

const withoutEnding = (word: string) => bare(word.replace(/(?:ing|en|[dt]e|(?<!en)d|[est])$/, ""));
/** What to look for inside other words. A short rest stands in too many of them: then the whole word, or nothing. */
const root = (word: string) => [withoutEnding(word), bare(word)].find((form) => form.length >= 4);
/** The same as patterns. Three letters have to be a word, maybe with an ending: "messen" and "mes". */
function rootPatterns(word: string): string[] {
  const long = root(word);
  const short = [withoutEnding(word), bare(word)].find((form) => form.length === 3);
  return [...(long ? [long] : []), ...(short ? [`\\m${short}(en|s|e|t)?\\M`] : [])];
}

/** Each term as its telling words. */
const termsOf = (queries: string[]): string[][] =>
  queries
    .map((query) => plainWords(query).filter((word) => !EVERYWHERE.has(word)))
    .filter((words) => words.some((word) => !WITH_ANOTHER.has(word)));

/** Long enough to be two words: "vispan" is also written as "vis pan" and "vis-pan". */
const LONG = 6;

/** A word as it stands in the text. Three letters stand in too many words, unless at an end of one. */
function pattern(word: string): string {
  if (word.length >= LONG) return `${word}|\\m${[...word].join("[ -]?")}`;
  if (word.length > 3) return word;
  return word.length === 3 ? `\\m${word}|${word}\\M` : `\\m${word}\\M`;
}

/** What the conditions below look in: the text without accents, what its words share, and its Dutch word forms. */
const searchable = (body: SQLWrapper) =>
  sql`${plainColumn(body)} as plain, ${bareColumn(plainColumn(body))} as bare, to_tsvector('dutch', ${body}) as forms`;

/** One of these words stands in the text, in another form too or as part of a longer word. */
function holdsAny(words: string[]): SQL {
  const roots = words.flatMap(rootPatterns);
  return sql`(plain ~ ${words.map(pattern).join("|")}
    ${roots.length ? sql`or bare ~ ${roots.join("|")}` : sql``}
    or forms @@ websearch_to_tsquery('dutch', ${words.map((word) => `"${word}"`).join(" or ")}))`;
}

/** The word or a form of it starts a word here. "Noten" in "genoten" does not, and that is chance more often. */
function starts(word: string): SQL {
  const roots = rootPatterns(word).map((form) => (form.startsWith("\\m") ? form : `\\m${form}`));
  return sql`(plain ~ ${`\\m${word}`} ${roots.length ? sql`or bare ~ ${roots.join("|")}` : sql``})`;
}

const asTyped = (column: SQL, word: string) => sql`${column} ~ ${`\\m${word}\\M`}`;

/* ----- where they are looked for ------------------------------------------------ */

/** The page of a chef, with the notes on it, asks this right. */
const CHEF_NOTES = "chefs.write";
const alive = (person: typeof chefs | typeof clients) => isNull(person.deletedAt);
/** The Dutch day of a moment, as a day key. */
const dayOf = (moment: SQLWrapper) => sql`(${moment} at time zone 'Europe/Amsterdam')::date::text`;

type Row = { over: string; chefId: string | null; clientId: string | null; datum: string | null; soort: string; body: string };

/**
 * The text field on the page of a chef or client. What came from the old system stands in it as one
 * block; that is taken apart, so every note has its own day. Once those notes have rows of their own,
 * only what was typed next to the block is still read here.
 */
async function pageNotes(person: "chef" | "client", words: string[], id: string | undefined): Promise<Row[]> {
  const [table, name, inRows] =
    person === "chef" ? [chefs, chefs.fullName, dossierNotes.chefId] : [clients, clients.companyName, dossierNotes.clientId];
  const { rows } = await db.execute<{ id: string; name: string; notes: string; copied: boolean }>(sql`
    select ${table.id} as id, ${name} as name, ${table.notes} as notes,
      exists (select 1 from ${dossierNotes} where ${dossierNotes.source} = 'old_system' and ${inRows} = ${table.id}) as copied
    from ${table} cross join lateral (select ${searchable(table.notes)}) as texts
    where ${and(alive(table), id ? sql`${table.id} = ${id}` : undefined, holdsAny(words))}
    order by ${table.id}`);
  return rows.flatMap(({ id, name, notes, copied }) => {
    const { own, parts } = splitOldDossier(notes);
    const note = { over: name, chefId: person === "chef" ? id : null, clientId: person === "client" ? id : null, soort: "notitie" };
    return [
      ...(own ? [{ ...note, datum: null, body: own }] : []),
      ...(copied ? [] : parts.map(({ notedOn, body }) => ({ ...note, datum: notedOn, body }))),
    ];
  });
}

/** Every other place, as far as the rights go. */
function sources(rights: ReadonlySet<string>, about: NoteSearch["about"]): SQL[] {
  const [chef, chefNotes, client, shift] = ["chefs.read", CHEF_NOTES, "clients.read", "shifts.read"].map((right) => rights.has(right));
  /** Only about whom was asked. */
  const asked = or(about?.chefId ? eq(chefs.id, about.chefId) : undefined, about?.clientId ? eq(clients.id, about.clientId) : undefined);
  const pair = sql`${chefs.fullName} || ' bij ' || ${clients.companyName}`;
  const list: SQL[] = [];

  const who = sql`coalesce(${chefs.fullName}, ${clients.companyName}), ${chefs.id}, ${clients.id}`;
  const mayRead = (aboutChefs: boolean) =>
    or(
      aboutChefs ? and(isNotNull(chefs.id), alive(chefs)) : undefined,
      client ? and(isNotNull(clients.id), alive(clients)) : undefined,
    );
  if (chefNotes || client) {
    list.push(
      sql`select 'd' || ${dossierNotes.id}, ${who}, ${dossierNotes.notedOn}::text, 'notitie', ${dossierNotes.body}
        from ${dossierNotes}
        left join ${chefs} on ${chefs.id} = ${dossierNotes.chefId}
        left join ${clients} on ${clients.id} = ${dossierNotes.clientId}
        where ${and(mayRead(chefNotes), asked)}`,
    );
  }
  if (chef || client) {
    list.push(
      sql`select 'c' || ${contactLogs.id}, ${who}, ${dayOf(contactLogs.createdAt)}, 'contactmoment', ${contactLogs.note}
        from ${contactLogs}
        left join ${chefs} on ${contactLogs.targetType} = 'chef' and ${chefs.id} = ${contactLogs.targetId}
        left join ${clients} on ${contactLogs.targetType} = 'client' and ${clients.id} = ${contactLogs.targetId}
        where ${and(mayRead(chef), asked)}`,
    );
  }
  // These name a chef and a client, so they take both rights.
  if (chef && client) {
    list.push(
      sql`select 'm' || ${matchIntel.id}, ${pair}, ${chefs.id}, ${clients.id}, ${dayOf(matchIntel.updatedAt)}, 'notitie over deze chef bij deze klant', ${matchIntel.note}
        from ${matchIntel}
        join ${chefs} on ${chefs.id} = ${matchIntel.chefId}
        join ${clients} on ${clients.id} = ${matchIntel.clientId}
        where ${and(alive(chefs), alive(clients), asked)}`,
    );
  }
  if (chef && client && shift) {
    list.push(
      sql`select 'p' || ${placementComments.id}, ${pair}, ${chefs.id}, ${clients.id}, ${dayOf(placementComments.createdAt)},
          case ${placementComments.authorKind} when 'chef' then 'bericht van de chef' when 'client' then 'bericht van de klant' else 'opmerking van kantoor' end,
          ${placementComments.body}
        from ${placementComments}
        join ${placements} on ${placements.id} = ${placementComments.placementId}
        join ${shifts} on ${shifts.id} = ${placements.shiftId}
        join ${chefs} on ${chefs.id} = ${placements.chefId}
        join ${clients} on ${clients.id} = ${shifts.clientId}
        where ${and(ne(placementComments.authorKind, "system"), alive(chefs), alive(clients), asked)}`,
    );
  }
  return list;
}

/* ----- the search ---------------------------------------------------------------- */

/**
 * The notes that fit best. First those with all words of one term as they were typed, then all words
 * in some form, then any word; within that who has the most words, then where they start a word, and
 * then the newest. `more`: there are more notes than `limit`.
 */
export async function searchNotes(
  { queries, about, limit }: NoteSearch,
  rights: ReadonlySet<string>,
): Promise<{ hits: NoteHit[]; more: boolean }> {
  const terms = termsOf(queries);
  const words = [...new Set(terms.flat())].filter((word) => !WITH_ANOTHER.has(word));
  const places = sources(rights, about);
  if (words.length === 0 || places.length === 0) return { hits: [], more: false };

  const everybody = !about?.chefId && !about?.clientId;
  const [ofChefs, ofClients] = await Promise.all([
    rights.has(CHEF_NOTES) && (everybody || about?.chefId) ? pageNotes("chef", words, about?.chefId) : [],
    rights.has("clients.read") && (everybody || about?.clientId) ? pageNotes("client", words, about?.clientId) : [],
  ]);
  const fromPages = [...ofChefs, ...ofClients];
  if (fromPages.length) {
    places.push(sql`select 'n' || lpad(n::text, 9, '0'), over, "chefId", "clientId", datum, soort, body
      from rows from (jsonb_to_recordset(${JSON.stringify(fromPages)}::jsonb)
        as (over text, "chefId" text, "clientId" text, datum text, soort text, body text)) with ordinality
        as page(over, "chefId", "clientId", datum, soort, body, n)`);
  }

  // The name counts too, so "parkeren hotel noord" finds the note about parking of that hotel first.
  const inName = (word: string) => asTyped(sql`name`, word);
  const typed = (word: string) => sql`(${asTyped(sql`plain`, word)} or ${inName(word)})`;
  const formed = (word: string) => sql`(${holdsAny([word])} or ${inName(word)})`;
  const oneTerm = (holds: (word: string) => SQL) => or(...terms.map((term) => and(...term.map(holds))));
  const howMany = (holds: (word: string) => SQL) => sql.join(words.map((word) => sql`${holds(word)}::int`), sql` + `);
  const { rows } = await db.execute<Row>(sql`
    with notes(key, over, "chefId", "clientId", datum, soort, body) as (${sql.join(places, sql` union all `)}),
      texts as materialized (select *, ${searchable(sql`body`)}, ${plainColumn(sql`over`)} as name from notes)
    select over, "chefId", "clientId", datum, soort, body from texts
    where ${holdsAny(words)}
    order by
      case when ${oneTerm(typed)} then 0 when ${oneTerm(formed)} then 1 else 2 end,
      ${howMany(formed)} desc,
      ${howMany(starts)} desc,
      datum desc nulls last,
      key
    limit ${limit + 1}`);

  const hits = rows.slice(0, limit).map(({ over, chefId, clientId, datum, soort, body }) => ({
    over,
    ...(chefId ? { chefId } : {}),
    ...(clientId ? { clientId } : {}),
    datum,
    soort,
    tekst: around(redact(body).text, words),
  }));
  return { hits, more: rows.length > limit };
}

/* ----- what is shown of a note ----------------------------------------------------- */

/**
 * The piece with the most of the words. Takes the whole text without the numbers and addresses in it:
 * a piece that is cut first can hold half a phone number that nothing recognises any more.
 */
function around(safeText: string, words: string[]): string {
  const text = safeText.replace(/\s+/g, " ").trim();
  if (text.length <= WINDOW) return text;
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map(({ 0: token, index }) => ({ plain: plainText(token), at: index }));
  const spots = tokens.flatMap(({ plain, at }, i) => {
    const withNext = plain + (tokens[i + 1]?.plain ?? "");
    const word = words.find(
      (w) =>
        withoutEnding(plain) === withoutEnding(w) ||
        (w.length > 2 && plain.includes(w)) ||
        bare(plain).includes(root(w) ?? "?") ||
        (w.length >= LONG && withNext.startsWith(w)),
    );
    return word ? [{ word, at }] : [];
  });
  const lead = WINDOW / 3;
  const room = WINDOW - lead;
  const count = (from: number) => new Set(spots.filter(({ at }) => at >= from && at < from + room).map(({ word }) => word)).size;
  const best = spots.reduce<number>((at, spot) => (count(spot.at) > count(at) ? spot.at : at), spots[0]?.at ?? 0);
  const from = Math.max(0, Math.min(best - lead, text.length - WINDOW + 1));
  const start = from === 0 ? 0 : text.indexOf(" ", from) + 1;
  const piece = text.slice(start, start + WINDOW - 2);
  const cut = start + piece.length < text.length;
  // Between two words, unless the last one goes on and on. Never through the middle of one sign.
  return `${start > 0 ? "…" : ""}${cut ? piece.replace(/\s+\S{0,40}$|[\uD800-\uDBFF]$/, "") : piece}${cut ? "…" : ""}`;
}
