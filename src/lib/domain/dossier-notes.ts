/**
 * What the office writes down about a chef or client, one row per note: who, on which day, what.
 *
 * The notes of the old system still stand as one block in `chefs.notes` and `clients.notes`.
 * `copyOldDossiers` makes a row of each of them and leaves the block as it is. Until somebody ran it a
 * screen shows the block; after it, the rows next to what only the field says (`readDossier`).
 *
 * Internal: a chef or client never reads any of this.
 */
import { and, asc, desc, eq, isNotNull, isNull, notInArray, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, clients, dossierNotes, users } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import type { Rights } from "@/lib/domain/new-people";
import { splitOldDossier, type OldPart } from "@/lib/domain/old-dossier";
import { amsterdamDayKey, formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";

/** Exactly one of the two. */
export type About = { chefId: string; clientId?: undefined } | { clientId: string; chefId?: undefined };
type By = { userId: string; rights: Rights };
type Refused = { ok: false; error: string };

export type DossierNote = {
  id: string;
  /** The day it is about, as a day key. Null: nobody knows. */
  notedOn: string | null;
  body: string;
  /** Null: not known, or that login is gone. */
  author: string | null;
  source: "office" | "old_system";
  /** Typed in the field under "Bewerken". It follows that field, so it is changed and taken away there. */
  inField: boolean;
  /** When it was written down here. */
  createdAt: Date;
};

/** A long talk fits. More is a document. */
export const MAX_NOTE_CHARS = 5000;

const rightTo = ({ chefId }: About, action: "read" | "write") => `${chefId ? "chefs" : "clients"}.${action}`;
const ofPerson = ({ chefId, clientId }: About) =>
  chefId ? eq(dossierNotes.chefId, chefId) : eq(dossierNotes.clientId, clientId!);
const day = (key: string) => formatDutchDay(key, { day: "numeric", month: "long", year: "numeric" });

/** The text of the field of somebody who is still here. In a transaction it holds on to that person. */
async function fieldOf(tx: TxConn, { chefId, clientId }: About): Promise<{ text: string } | null> {
  const [row] = chefId
    ? await tx.select({ text: chefs.notes }).from(chefs).where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt))).for("share")
    : await tx.select({ text: clients.notes }).from(clients).where(and(eq(clients.id, clientId!), isNull(clients.deletedAt))).for("share");
  return row ? { text: row.text ?? "" } : null;
}

/* ----- notes of the office ----------------------------------------------------- */

export async function addDossierNote(
  { body: typed, notedOn, ...about }: About & { body: string; notedOn: string | null },
  by: By,
): Promise<{ ok: true; id: string } | Refused> {
  const no = (error: string): Refused => ({ ok: false, error });
  if (!by.rights.has(rightTo(about, "write"))) return no(`Je mag niets vastleggen over een ${about.chefId ? "chef" : "klant"}.`);
  // A browser sends two signs for the end of a line, and the field on the page counts one.
  const body = typed.replace(/\r\n?/g, "\n").trim();
  if (!/[\p{L}\p{N}]/u.test(body)) return no("Schrijf op wat je wilt bewaren.");
  if (body.length > MAX_NOTE_CHARS) return no(`Dit is te lang voor één notitie: het mag hoogstens ${MAX_NOTE_CHARS} tekens zijn. Maak er twee van.`);
  if (notedOn !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(notedOn) || !parseDutchDateTime(notedOn, "12:00") || notedOn < "2000-01-01") {
      return no("Deze dag bestaat niet. Kies een andere.");
    }
    if (notedOn > amsterdamDayKey(new Date())) return no("Deze dag moet nog komen. Kies vandaag of eerder.");
  }

  const audit = await stampFromRequest({
    userId: by.userId,
    action: "dossier.note_added",
    resource: about.chefId ? "chefs" : "clients",
    resourceId: about.chefId ?? about.clientId,
  });
  return withTx(async (tx) => {
    if (!(await fieldOf(tx, about))) return no(`Deze ${about.chefId ? "chef" : "klant"} bestaat niet (meer).`);
    const [row] = await tx.insert(dossierNotes).values({ ...about, body, notedOn, authorId: by.userId }).returning({ id: dossierNotes.id });
    await recordAuditCore({ ...audit, after: { ...(audit.after as object | undefined), noteId: row!.id, notedOn } }, tx);
    return { ok: true as const, id: row!.id };
  });
}

/** Only what the office wrote here. What came over from the old system stays, and what stands in the field goes there. */
export async function removeDossierNote({ id, ...about }: About & { id: string }, by: By): Promise<{ ok: true } | Refused> {
  if (!by.rights.has(rightTo(about, "write"))) return { ok: false, error: `Je mag niets weghalen bij een ${about.chefId ? "chef" : "klant"}.` };
  const audit = await stampFromRequest({
    userId: by.userId,
    action: "dossier.note_removed",
    resource: about.chefId ? "chefs" : "clients",
    resourceId: about.chefId ?? about.clientId,
  });
  const done = await withTx(async (tx) => {
    const [row] = await tx
      .delete(dossierNotes)
      // As text: an id from a form can have any shape.
      .where(and(sql`${dossierNotes.id}::text = ${id}`, ofPerson(about), eq(dossierNotes.source, "office"), isNull(dossierNotes.sourceKey)))
      .returning({ authorId: dossierNotes.authorId, notedOn: dossierNotes.notedOn });
    if (!row) return false;
    const gone = { noteId: id, writtenBy: row.authorId, notedOn: row.notedOn };
    await recordAuditCore({ ...audit, after: { ...(audit.after as object | undefined), ...gone } }, tx);
    return true;
  });
  return done ? { ok: true } : { ok: false, error: "Deze notitie staat er niet (meer)." };
}

/** The newest first, and what has no day at the end. Nothing for who may not read about this person. */
export async function listDossierNotes(about: About, rights: Rights): Promise<DossierNote[]> {
  if (!rights.has(rightTo(about, "read"))) return [];
  return db
    .select({
      id: dossierNotes.id,
      notedOn: dossierNotes.notedOn,
      body: dossierNotes.body,
      author: sql<string | null>`coalesce(${users.name}, ${users.email}, ${dossierNotes.authorName})`,
      source: dossierNotes.source,
      inField: sql<boolean>`${dossierNotes.source} = 'office' and ${dossierNotes.sourceKey} is not null`,
      createdAt: dossierNotes.createdAt,
    })
    .from(dossierNotes)
    .leftJoin(users, eq(users.id, dossierNotes.authorId))
    .where(ofPerson(about))
    .orderBy(sql`${dossierNotes.notedOn} desc nulls last`, desc(dossierNotes.createdAt), desc(dossierNotes.id));
}

/* ----- the block of the old system ---------------------------------------------- */

type Part = OldPart & { key: string };

/**
 * `sourceKey` is only of this note within one text, so the id of the person goes in front. The day of a
 * note that still has to come is not known today and is one day: the key is made as if it had come.
 */
function partsOf(about: About, text: string): { own: string; parts: Part[] } {
  const { own, parts } = splitOldDossier(text);
  const keys = splitOldDossier(text, "9999-12-31").parts;
  return { own, parts: parts.map((part, i) => ({ ...part, key: `${about.chefId ?? about.clientId}:${keys[i]!.sourceKey}` })) };
}

/** Text without a day stood somewhere, and that place says what it is about. */
const PLACE = "Stond onder de notitie van ";
const bodyOf = ({ body, below }: Part) =>
  below ? `${PLACE}${below.notedOn ? day(below.notedOn) : "een onbekende dag"}${below.author ? ` (${below.author})` : ""}:\n${body}` : body;
/** Text that only stood under a note, for who wants to show the agreements first. */
export const stoodUnderANote = (body: string) => body.startsWith(PLACE);

/** A line of only this kind says when the copy was made. That is no note. */
const NO_NOTE = /^[\s═=]*Oud systeem \(ShiftManager.*$/gm;
/** "08/07/2026" and "2026-07-08" are the same three words. */
const wordsIn = (text: string) => (text.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.replace(/^0+(?=\d)/, ""));

/** How many words of the text are in none of the parts. */
function lostWords(text: string, own: string, parts: Part[]): number {
  const kept = new Map<string, number>();
  for (const word of wordsIn([own, ...parts.map((p) => `${p.notedOn ?? ""} ${p.author ?? ""} ${p.body}`)].join("\n"))) {
    kept.set(word, (kept.get(word) ?? 0) + 1);
  }
  let lost = 0;
  for (const word of wordsIn(text.replace(NO_NOTE, ""))) {
    const left = kept.get(word) ?? 0;
    if (left === 0) lost++;
    else kept.set(word, left - 1);
  }
  return lost;
}

/** Not a word may get lost, so then nothing is written. */
class LostWords extends Error {
  name = "LostWords";
}

/**
 * A row for every note in the block. Run again it adds only what was not there, and a note of which the
 * text in the field changed gets that text. No old note is ever taken away.
 *
 * `typedBy`: somebody just saved the field. What is new in it was written by that person, today, unless
 * it says otherwise itself. Those rows follow the field: a line that went there goes here too.
 */
export async function importOldDossier(
  tx: TxConn,
  { text, typedBy, ...about }: About & { text: string; typedBy?: string },
): Promise<{ added: number; undated: number }> {
  const { own, parts } = partsOf(about, text);
  if (lostWords(text, own, parts) > 0) throw new LostWords("Not every word of this text is in a note.");
  if (typedBy) {
    const gone = notInArray(dossierNotes.sourceKey, parts.map((part) => part.key));
    await tx.delete(dossierNotes).where(and(ofPerson(about), eq(dossierNotes.source, "office"), isNotNull(dossierNotes.sourceKey), gone));
  }
  const before = await copiedOf(tx, about);
  const now = Date.now();
  const rows = parts.map((part, i) => ({
    ...about,
    ...(typedBy && !part.notedOn && !part.author
      ? { notedOn: amsterdamDayKey(new Date(now)), authorId: typedBy }
      : { notedOn: part.notedOn, authorName: part.author }),
    body: bodyOf(part),
    source: typedBy ? ("office" as const) : ("old_system" as const),
    sourceKey: part.key,
    // Without a day they stay in the order they had.
    createdAt: new Date(now - i),
  }));
  for (const { sourceKey, body } of rows.filter((r) => before.has(r.sourceKey) && before.get(r.sourceKey) !== r.body)) {
    await tx
      .update(dossierNotes)
      .set({ body })
      .where(and(eq(dossierNotes.sourceKey, sourceKey), ofPerson(about)));
  }
  const fresh = rows.filter((r) => !before.has(r.sourceKey));
  if (fresh.length === 0) return { added: 0, undated: 0 };
  const added = await tx.insert(dossierNotes).values(fresh).onConflictDoNothing().returning({ notedOn: dossierNotes.notedOn });
  return { added: added.length, undated: added.filter((r) => r.notedOn === null).length };
}

/** What was copied out of the field of this person: the key of each note with its text. Empty when nobody ran the script yet. */
async function copiedOf(conn: typeof db | TxConn, about: About): Promise<Map<string, string>> {
  const rows = await conn
    .select({ key: dossierNotes.sourceKey, body: dossierNotes.body })
    .from(dossierNotes)
    .where(and(ofPerson(about), isNotNull(dossierNotes.sourceKey)));
  return new Map(rows.map((r) => [r.key ?? "", r.body]));
}

/**
 * Everything that is written down about this person: the notes, and what only the field says. Before the
 * block was copied that is the whole text; after it, what stands above the block and what is no note yet.
 */
export async function readDossier(
  about: About,
  text: string | null,
  rights: Rights,
): Promise<{ field: string; notes: DossierNote[] }> {
  if (!rights.has(rightTo(about, "read"))) return { field: "", notes: [] };
  const [notes, copied] = await Promise.all([listDossierNotes(about, rights), copiedOf(db, about)]);
  if (!text || copied.size === 0) return { field: text ?? "", notes };
  const { own, parts } = partsOf(about, text);
  const loose = parts
    .filter((part) => copied.get(part.key) !== bodyOf(part))
    // Written as the block has it, so it is read the same way again.
    .map((p) => (p.notedOn ? `• ${p.notedOn}${p.author ? ` (${p.author})` : ""}: ${p.body}` : p.body));
  return { field: [own, ...loose].filter(Boolean).join("\n\n"), notes };
}

/**
 * This person saved the field. When the block was copied before, what was typed in or below it becomes a
 * note too: a search does not read there any more.
 */
export async function copyWhatWasTyped(about: About, userId: string): Promise<void> {
  try {
    await withTx(async (tx) => {
      if ((await copiedOf(tx, about)).size === 0) return;
      const field = await fieldOf(tx, about);
      if (field) await importOldDossier(tx, { ...about, text: field.text, typedBy: userId });
    });
  } catch (err) {
    // The field itself is saved, and the page shows what is no note yet. The message can hold the text.
    console.error("[dossier] typed text not copied:", err instanceof Error ? err.name : "unknown error");
  }
}

export type CopyCount = {
  /** With a block in the field. */
  people: number;
  notes: number;
  undated: number;
  /** Rows that are new. Without `write`: that would be. */
  added: number;
  /** People of whom a word would get lost. For them nothing is written. */
  notLossless: number;
};

/** The counts, and with `write` the rows. Each person is one transaction. */
export async function copyOldDossiers({ write }: { write: boolean }): Promise<{ chefs: CopyCount; clients: CopyCount }> {
  const ofChefs = await db
    .select({ chefId: chefs.id })
    .from(chefs)
    .where(and(isNotNull(chefs.notes), isNull(chefs.deletedAt)))
    .orderBy(asc(chefs.id));
  const ofClients = await db
    .select({ clientId: clients.id })
    .from(clients)
    .where(and(isNotNull(clients.notes), isNull(clients.deletedAt)))
    .orderBy(asc(clients.id));

  const copy = async (people: About[]): Promise<CopyCount> => {
    const sum: CopyCount = { people: 0, notes: 0, undated: 0, added: 0, notLossless: 0 };
    for (const about of people) {
      await withTx(async (tx) => {
        const text = (await fieldOf(tx, about))?.text;
        if (!text) return;
        const { own, parts } = partsOf(about, text);
        if (parts.length === 0) return;
        sum.people++;
        sum.notes += parts.length;
        sum.undated += parts.filter((p) => p.notedOn === null).length;
        if (lostWords(text, own, parts) > 0) {
          sum.notLossless++;
          return;
        }
        if (write) {
          sum.added += (await importOldDossier(tx, { ...about, text })).added;
        } else {
          const there = await copiedOf(tx, about);
          sum.added += parts.filter((part) => !there.has(part.key)).length;
        }
      });
    }
    return sum;
  };
  return { chefs: await copy(ofChefs), clients: await copy(ofClients) };
}
