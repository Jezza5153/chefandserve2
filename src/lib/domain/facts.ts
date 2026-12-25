/**
 * What the office wants remembered, for the page, the assistant and the nightly proposals alike.
 *
 *   rule        one chef at one client: "block", "penalty" (rather not) or "boost" (gladly)
 *   fact        about a chef or a client, for everybody at the office
 *   preference  of one person, and only that person sees it
 *
 * Nothing counts before a person said it or said yes to it. There is one rule per chef and client:
 * the last one counts, whoever made it, and the answer names the one it replaces. A rule says
 * something about shifts to come. What already stands is told (`planned`) and never touched.
 *
 * Internal: a chef or client never reads any of this, not even that there is a rule.
 */
import { and, count, desc, eq, gt, gte, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";

import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { aiFacts, chefs, clients, placements, shifts, users, type AiFact } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { factRefusal, plain } from "@/lib/domain/fact-refusal";
import type { Rights } from "@/lib/domain/new-people";
import {
  amsterdamDayKey,
  amsterdamMidnightUtc,
  formatDutchDay,
  formatDutchTime,
  getDutchMonthRange,
  getDutchPeriod,
  parseDutchDateTime,
  shiftMonthKey,
} from "@/lib/dutch-time";
import { formatPlacementStatus } from "@/lib/labels";

type Conn = typeof db | TxConn;
export type FactKind = AiFact["kind"];
export type FactEffect = NonNullable<AiFact["effect"]>;

export type FactInput = {
  /** One sentence. A rule may leave it out: then the effect says it. */
  text?: string | null;
  chefId?: string | null;
  clientId?: string | null;
  /** Makes it a rule. Needs a chef and a client. */
  effect?: FactEffect | null;
  /** The last day it counts, as "2027-03-01". Left out: see `howLong`. */
  until?: string | null;
};
/** Who says it, with the rights of that person. `source`: a screen of the office (the default) or the chat. */
export type By = { userId: string; rights: Rights; source?: "office" | "chat" };

type Refused = { ok: false; error: string };
/** The rule that stood between this chef and client, for "Vervangt: ...". */
export type Replaced = Pick<FactRow, "id" | "effect" | "statement" | "saidBy" | "decidedAt" | "validUntil">;
export type Saved = {
  ok: true;
  id: string;
  kind: FactKind;
  /** It stood there already; its term starts again. */
  known: boolean;
  /** The id of the rule it takes the place of. */
  replaced: string | null;
  /** Null: no end. */
  validUntil: string | null;
  /** With "block" and "penalty": the shifts that already stand. They stay. */
  planned: Planned[];
  /** What to tell with it. A fact is only read by people and the assistant; nothing follows it by itself. */
  note: string | null;
};

/** Longer is a note, not something to remember. */
export const MAX_FACT_CHARS = 300;
/** All preferences of a person go along with every question. */
export const MAX_PREFERENCES = 50;

const noteFor = (kind: FactKind) => (kind === "fact" ? "Het programma houdt hier niet vanzelf rekening mee." : null);

/** What each rule says, as a sentence and as a choice on a screen. */
export const RULE_TEXT: Record<FactEffect, string> = {
  block: "Niet meer bij deze klant",
  penalty: "Liever niet bij deze klant",
  boost: "Graag bij deze klant",
};

/* ----- what somebody wants to save, checked --------------------------------- */

export const factKind = (input: Pick<FactInput, "chefId" | "clientId" | "effect">): FactKind =>
  input.effect ? "rule" : input.chefId || input.clientId ? "fact" : "preference";

/** As the migration writes it, so a line that came along from the old list is the same line. */
export const normalizeFact = (text: string) =>
  text.toLowerCase().replace(/\s+/g, " ").replace(/[.!?\s]+$/, "").trim();

const inOneLine = (text: string) =>
  text.replace(/\p{Cf}/gu, "").replace(/[\s\p{Cc}]+/gu, " ").trim();

type About = Pick<AiFact, "kind" | "chefId" | "clientId">;

/**
 * Why this person may not write it down or take it away, or null. A rule is planning and stands in
 * the file of the chef. The client in it is no person, so a planner can make one, as with the block list.
 */
function missingRight({ kind, chefId, clientId }: About, rights: Rights): string | null {
  if (kind === "rule" && !rights.has("shifts.write")) return "Je mag geen vaste regels voor de planning maken.";
  if (chefId && !rights.has("chefs.write")) return "Je mag niets vastleggen over een chef.";
  if (kind !== "rule" && clientId && !rights.has("clients.write")) return "Je mag niets vastleggen over een klant.";
  return null;
}

/** The same day `n` months later, or the last day of that month when it has no such day. */
function monthsLater(dayKey: string, n: number): string {
  const month = getDutchMonthRange(shiftMonthKey(dayKey.slice(0, 7), n));
  const day = `${month.startKey.slice(0, 8)}${dayKey.slice(8)}`;
  return day > month.endKey ? month.endKey : day;
}

/**
 * A day that was named goes first. Otherwise a remark about a chef and "rather not" or "gladly" end
 * after six months: people change. "Not there any more" and facts about a client stay, and the
 * office is asked after a year if they are still so.
 */
function howLong({ kind, chefId }: About, effect: FactEffect | null, until: string | null) {
  const today = amsterdamDayKey(new Date());
  if (until || kind === "preference") return { validUntil: until, reviewAt: null };
  if (kind === "rule" ? effect !== "block" : chefId) return { validUntil: monthsLater(today, 6), reviewAt: null };
  return { validUntil: null, reviewAt: amsterdamMidnightUtc(monthsLater(today, 12)) };
}

type Line = Pick<AiFact, "kind" | "statement" | "statementNorm" | "chefId" | "clientId" | "personalTo" | "effect" | "validUntil" | "reviewAt">;
type Ready = { ok: true; line: Line; chefName: string | null; clientName: string | null };

/** Everything that can be said about it before anything is written. `asked`: a proposal, which may be longer. */
async function check(input: FactInput, by: By, asked = ""): Promise<Ready | Refused> {
  const no = (error: string): Refused => ({ ok: false, error });
  const about = { kind: factKind(input), chefId: input.chefId || null, clientId: input.clientId || null };
  const effect = input.effect || null;
  if (effect && !(about.chefId && about.clientId)) {
    return no("Een vaste regel gaat over één chef bij één klant. Kies ze allebei.");
  }
  if (effect && !Object.hasOwn(RULE_TEXT, effect)) return no("Kies wat er moet gebeuren: niet meer, liever niet of graag.");
  const right = missingRight(about, by.rights);
  if (right) return no(right);

  const typed = inOneLine(input.text ?? "");
  // A line or a dot in the field is nothing.
  const statement = /[\p{L}\p{N}]/u.test(typed) ? typed : effect ? RULE_TEXT[effect] : "";
  if (!statement) return no("Schrijf op wat onthouden moet worden.");
  if ([...statement].length > MAX_FACT_CHARS && statement !== inOneLine(asked)) {
    return no(`Houd het kort: hoogstens ${MAX_FACT_CHARS} tekens.`);
  }
  const until = input.until?.trim() || null;
  if (until && !(/^\d{4}-\d{2}-\d{2}$/.test(until) && parseDutchDateTime(until, "12:00"))) return no("Deze einddatum bestaat niet.");
  const today = amsterdamDayKey(new Date());
  if (until && until < today) return no("Deze einddatum is al voorbij. Kies een dag vanaf vandaag.");
  if (until && until > monthsLater(today, 120)) return no("Deze einddatum ligt te ver weg. Kies een dag binnen tien jaar.");

  const { chefName, clientName, gone } = await namesOf(db, about);
  if (gone) return no(gone);
  const why = factRefusal(statement, [chefName, clientName]);
  if (why) return no(why);
  if (about.kind !== "preference" && !by.rights.has("clients.read") && (await namesAnotherClient(statement, clientName))) {
    return no("Hier staat de naam van een andere klant in. Schrijf alleen op wat over deze chef gaat.");
  }

  const line = {
    ...about,
    effect,
    statement,
    statementNorm: normalizeFact(statement),
    personalTo: about.kind === "preference" ? by.userId : null,
    ...howLong(about, effect, until),
  };
  return { ok: true, line, chefName, clientName };
}

/**
 * Who may not read the file of a client does not write about one either, in a line that others read.
 * `clientName`: whom the line is about. That name can hold the one of another client, or be the same:
 * one company has more than one place.
 */
async function namesAnotherClient(statement: string, clientName: string | null): Promise<boolean> {
  const own = ` ${plain(clientName ?? "")} `;
  const said = ` ${plain(statement)} `;
  const besidesOwn = said.split(own).join(" , ");
  const rows = await db.select({ name: clients.companyName }).from(clients).where(isNull(clients.deletedAt));
  return rows.some(({ name }) => {
    const other = ` ${plain(name)} `;
    return other.length > 4 && (own.includes(other) ? besidesOwn : said).includes(other);
  });
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** An id can come from a form. What is no id finds nothing, instead of an error of the database. */
const thisFact = (id: string) => (UUID.test(id) ? eq(aiFacts.id, id) : sql`false`);

/** The names, or which of the two is not there. In a transaction it holds on to both, so neither goes away meanwhile. */
async function namesOf(conn: Conn, { chefId, clientId }: Pick<AiFact, "chefId" | "clientId">) {
  const [chef] = chefId
    ? await conn.select({ name: chefs.fullName }).from(chefs).where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt))).for("share")
    : [];
  const [client] = clientId
    ? await conn.select({ name: clients.companyName }).from(clients).where(and(eq(clients.id, clientId), isNull(clients.deletedAt))).for("share")
    : [];
  const gone = chefId && !chef ? "Deze chef bestaat niet (meer)." : clientId && !client ? "Deze klant bestaat niet (meer)." : null;
  return { chefName: chef?.name ?? null, clientName: client?.name ?? null, gone };
}

/* ----- saving ----------------------------------------------------------------- */

/** One at a time about the same chef, client or person. Held until the transaction ends. */
const lockSubject = (tx: TxConn, { chefId, clientId, personalTo }: Pick<AiFact, "chefId" | "clientId" | "personalTo">) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`facts:${chefId ?? ""}:${clientId ?? ""}:${personalTo ?? ""}`}, 0))`);

const isOrNull = (column: AnyPgColumn, value: string | null) => (value === null ? isNull(column) : eq(column, value));

/** A reason for the person, found inside the transaction. */
class No extends Error {}

/** Where a line comes from. `proposal`: the row that waited for a yes. `instead`: the id of the line that somebody changed into this one. */
type From = { proposal?: AiFact; instead?: string };

/** Call it inside a transaction, after `lockSubject`. */
async function write(tx: TxConn, line: Line, by: By, { proposal, instead }: From): Promise<Omit<Saved, "ok" | "planned" | "note">> {
  const { gone } = await namesOf(tx, line);
  if (gone) throw new No(gone);

  const now = new Date();
  const about = and(isOrNull(aiFacts.chefId, line.chefId), isOrNull(aiFacts.clientId, line.clientId));
  const [same] = await tx
    .select()
    .from(aiFacts)
    .where(
      and(
        about,
        eq(aiFacts.statementNorm, line.statementNorm),
        isOrNull(aiFacts.personalTo, line.personalTo),
        // A refused proposal holds its place too.
        inArray(aiFacts.status, ["proposed", "active", "dismissed"]),
      ),
    );
  const [changed] = instead
    ? await tx
        .select()
        .from(aiFacts)
        .where(and(thisFact(instead), about, isOrNull(aiFacts.personalTo, line.personalTo), eq(aiFacts.status, "active")))
    : [];
  /** Questions that are answered with this. */
  const settle = (id: string) =>
    tx
      .update(aiFacts)
      .set({ status: "replaced", replacedBy: id, updatedAt: now })
      .where(
        and(
          eq(aiFacts.status, "proposed"),
          ne(aiFacts.id, id),
          or(
            proposal && eq(aiFacts.id, proposal.id),
            line.personalTo ? undefined : and(about, eq(aiFacts.statementNorm, line.statementNorm)),
            line.kind === "rule" ? and(about, eq(aiFacts.kind, "rule")) : undefined,
          ) ?? sql`false`,
        ),
      );

  if (same?.status === "active" && !hasEnded(same)) {
    const twice = changed && changed.id !== same.id ? changed.id : null;
    const known = { id: same.id, kind: same.kind, known: true, replaced: twice };
    const nowOnce = () =>
      twice && tx.update(aiFacts).set({ status: "replaced", replacedBy: same.id, updatedAt: now }).where(eq(aiFacts.id, twice));
    const { validUntil, reviewAt } = line;
    if (same.kind === line.kind && same.effect === line.effect) {
      await tx.update(aiFacts).set({ validUntil, reviewAt, updatedAt: now }).where(eq(aiFacts.id, same.id));
      await nowOnce();
      await settle(same.id);
      return { ...known, validUntil };
    }
    // The rule says it in the same words. A remark may not put the rule aside.
    if (line.kind === "fact" && same.kind === "rule") {
      await nowOnce();
      await settle(same.id);
      return { ...known, validUntil: same.validUntil };
    }
  }

  const [rule] = line.kind === "rule" ? await tx.select().from(aiFacts).where(standingRule(line.chefId!, line.clientId!)) : [];
  const goes = [rule, same, changed].flatMap((old) => (old?.status === "active" ? [old.id] : []));
  if (goes.length > 0) {
    await tx.update(aiFacts).set({ status: "replaced", updatedAt: now }).where(inArray(aiFacts.id, goes));
  }
  if (line.kind === "preference") {
    const [own] = await tx
      .select({ n: count() })
      .from(aiFacts)
      .where(and(eq(aiFacts.kind, "preference"), eq(aiFacts.status, "active"), eq(aiFacts.personalTo, line.personalTo!), notEnded()));
    if (own!.n >= MAX_PREFERENCES) {
      throw new No(`Er staan al ${MAX_PREFERENCES} dingen op je eigen lijst. Haal er eerst een weg die niet meer klopt.`);
    }
  }

  const values = {
    ...line,
    status: "active" as const,
    source: proposal?.source ?? by.source ?? "office",
    saidBy: proposal?.saidBy ?? by.userId,
    decidedBy: by.userId,
    decidedAt: now,
    updatedAt: now,
  };
  // Refused before and now said by a person: that one counts, on the row that was there.
  const waiting = same && same.status !== "active" ? same.id : proposal?.id;
  const [row] = waiting
    ? await tx.update(aiFacts).set(values).where(eq(aiFacts.id, waiting)).returning({ id: aiFacts.id })
    : await tx.insert(aiFacts).values(values).returning({ id: aiFacts.id });
  const id = row!.id;
  if (goes.length > 0) await tx.update(aiFacts).set({ replacedBy: id }).where(inArray(aiFacts.id, goes));
  await settle(id);
  return { id, kind: line.kind, known: false, replaced: rule && !hasEnded(rule) ? rule.id : (changed?.id ?? null), validUntil: line.validUntil };
}

const standingRule = (chefId: string, clientId: string) =>
  and(eq(aiFacts.kind, "rule"), eq(aiFacts.status, "active"), eq(aiFacts.chefId, chefId), eq(aiFacts.clientId, clientId));

/** Checks, writes and logs. The log says that something was remembered, never what. */
async function save(input: FactInput, by: By, from: From = {}): Promise<Saved | Refused> {
  const { proposal } = from;
  const ready = await check(input, by, proposal?.statement);
  if (!ready.ok) return ready;
  const { line } = ready;
  const { kind, effect, chefId, clientId, validUntil } = line;
  const audit = await stampFromRequest({
    userId: by.userId,
    action: proposal ? "facts.accepted" : "facts.saved",
    resource: "ai_facts",
    after: { kind, effect, chefId, clientId, validUntil, source: proposal?.source ?? by.source ?? "office" },
  });
  try {
    const written = await withTx(async (tx) => {
      await lockSubject(tx, line);
      if (proposal) {
        const [open] = await tx
          .select({ id: aiFacts.id })
          .from(aiFacts)
          .where(and(eq(aiFacts.id, proposal.id), eq(aiFacts.status, "proposed")))
          .for("update");
        if (!open) throw new No(ANSWERED);
      }
      const done = await write(tx, line, by, from);
      const after = { ...(audit.after as object), known: done.known, replaced: done.replaced };
      await recordAuditCore({ ...audit, resourceId: done.id, after }, tx);
      return done;
    });
    return { ok: true, ...written, planned: await plannedFor(line), note: noteFor(written.kind) };
  } catch (err) {
    if (err instanceof No) return { ok: false, error: err.message };
    throw err;
  }
}

const ANSWERED = "Dit voorstel is al beantwoord.";
const GONE = "Dit staat er niet (meer).";

/**
 * Somebody at the office says it, so it counts at once. `instead`: the id of the line about the same
 * chef, client or person that was changed into this one. That one goes in the same moment.
 */
export const saveFact = (input: FactInput, by: By, instead?: string): Promise<Saved | Refused> => save(input, by, { instead });

export type FactPreview = Omit<Saved, "id" | "replaced"> &
  Pick<Line, "statement" | "effect" | "reviewAt"> &
  Pick<Ready, "chefName" | "clientName"> & { replaces: Replaced | null };

/** What `saveFact` would do with it, for a card or a form that asks first. Writes nothing. */
export async function previewFact(input: FactInput, by: By): Promise<FactPreview | Refused> {
  const ready = await check(input, by);
  if (!ready.ok) return ready;
  const { line, chefName, clientName } = ready;
  const { kind, statement, effect, validUntil, reviewAt } = line;
  const [standing] = await rowsOf(
    and(
      eq(aiFacts.status, "active"),
      eq(aiFacts.kind, kind),
      isOrNull(aiFacts.chefId, line.chefId),
      isOrNull(aiFacts.clientId, line.clientId),
      isOrNull(aiFacts.personalTo, line.personalTo),
      kind === "rule" ? undefined : eq(aiFacts.statementNorm, line.statementNorm),
      notEnded(),
    ),
    by,
  );
  const known = !!standing && normalizeFact(standing.statement) === line.statementNorm && standing.effect === effect;
  return {
    ok: true,
    kind,
    known,
    replaces: known ? null : (standing ?? null),
    statement,
    effect,
    chefName,
    clientName,
    validUntil,
    reviewAt,
    planned: await plannedFor(line),
    note: noteFor(kind),
  };
}

/* ----- proposals --------------------------------------------------------------- */

const NUMBERS = ["twee", "drie", "vier", "vijf", "zes", "zeven", "acht", "negen", "tien"];
/** All of these say no: "nooit op zondag" is "niet op zondag". */
const NO = new Set("niet geen nooit nergens niemand not no never nobody".split(" "));
/** Words that turn a sentence around. With one more or less it is another sentence. */
const TURNS = new Set("niet zonder alleen behalve liever without only except".split(" "));
const SMALL = new Set(
  `de het een en of is zijn was wordt worden hij zij ze die dat deze dit van voor bij met op in aan te om er ook graag altijd steeds
  telkens iedere elke keer eigenlijk meestal vaak echt wel dus nog wil willen moet moeten heeft hebben hun haar meer
  the a an and are to of for with at on always wants has have`.split(/\s+/),
);

const read = (text: string) => {
  const words = plain(text)
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !SMALL.has(w))
    .map((w) => (NUMBERS.includes(w) ? String(NUMBERS.indexOf(w) + 2) : NO.has(w) ? "niet" : w));
  const exact = words.filter((w) => TURNS.has(w) || /\d/.test(w));
  const telling = [...new Set(words.filter((w) => !exact.includes(w)))];
  return { exact: [...new Set(exact)].sort().join(" "), telling, short: exact.length + telling.length < 2 };
};
/** "kok" and "koks", "ontbijt" and "ontbijten". */
const sameWord = (a: string, b: string) => {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.startsWith(short) && (long === short || (short.length > 2 && /^(e|en|n|s|t)$/.test(long.slice(short.length))));
};
const within = (a: string[], b: string[]) => a.length > 0 && a.every((w) => b.some((other) => sameWord(w, other)));

/**
 * Is there nothing new in this sentence? "Wil steeds 2 koks" after "Wil altijd twee koks, ook op zondag".
 * With `answered` (refused, taken away or still a question) the old one with some words added is the same too.
 */
export function saysTheSame(fresh: string, old: string, answered = false): boolean {
  const [a, b] = [read(fresh), read(old)];
  return a.exact === b.exact && (within(a.telling, b.telling) || (answered && !b.short && within(b.telling, a.telling)));
}

/**
 * Can both be about the same? A program ties a sentence to a chef or a client one night and not the
 * next, so one of the two may miss what the other has. Lines about another chef or client are left
 * out before this.
 */
function aboutTheSame(old: AiFact, { line, chefName, clientName }: Ready): boolean {
  const pairs = [[old.chefId, line.chefId], [old.clientId, line.clientId]];
  if (pairs.some(([a, b]) => a && a === b)) return true;
  if (!line.chefId && !line.clientId) return old.personalTo !== null;
  const words = ` ${plain(old.statement)} `;
  return !old.chefId && !old.clientId && [chefName, clientName].some((name) => name && words.includes(` ${plain(name)} `));
}

/** What says more: a preference is of one person, a fact is only read, and the planning obeys a rule. */
const WEIGHT: Record<FactKind, number> = { preference: 0, fact: 1, rule: 2 };

/** Is there an answer to this already, or a question that still waits? */
function hasAnswer(old: AiFact, ready: Ready): boolean {
  const { line } = ready;
  if ((old.status === "active" && hasEnded(old)) || !aboutTheSame(old, ready)) return false;
  if (line.kind === "rule" && old.kind === "rule" && old.status !== "replaced") {
    return old.status !== "active" || old.effect === line.effect;
  }
  if (old.status === "active" && WEIGHT[old.kind] < WEIGHT[line.kind]) return false;
  return saysTheSame(line.statement, old.statement, old.status !== "active");
}

/**
 * Asks one person about lines a program found, and gives how many were new. Never more than a
 * question: nothing counts before that person says yes. Left out are what may not be remembered,
 * what this person has no right to, and what was known, refused or taken away in the past year,
 * also in other words or tied to only one of the two. A refused rule keeps every rule for that chef
 * and client away as long.
 */
export async function proposeFacts(facts: FactInput[], forUserId: string): Promise<number> {
  if (facts.length === 0) return 0;
  const by: By = { userId: forUserId, rights: (await resolveAiActor(forUserId)).effectivePerms };
  let asked = 0;
  for (const input of facts) {
    const ready = await check(input, by);
    if (!ready.ok) continue;
    const { line } = ready;
    asked += await withTx(async (tx) => {
      await lockSubject(tx, line);
      if ((await namesOf(tx, line)).gone) return 0;
      const before = await tx
        .select()
        .from(aiFacts)
        .where(
          and(
            line.chefId ? or(isNull(aiFacts.chefId), eq(aiFacts.chefId, line.chefId)) : undefined,
            line.clientId ? or(isNull(aiFacts.clientId), eq(aiFacts.clientId, line.clientId)) : undefined,
            or(eq(aiFacts.personalTo, forUserId), line.kind === "preference" ? undefined : isNull(aiFacts.personalTo)),
            or(
              inArray(aiFacts.status, ["proposed", "active"]),
              gt(aiFacts.updatedAt, amsterdamMidnightUtc(monthsLater(amsterdamDayKey(new Date()), -12))),
            ),
          ),
        );
      if (before.some((old) => hasAnswer(old, ready))) return 0;
      const added = await tx
        .insert(aiFacts)
        .values({
          ...line,
          // How long it counts is worked out at the yes. Until then only a day that was named.
          validUntil: input.until?.trim() || null,
          reviewAt: null,
          status: "proposed",
          personalTo: forUserId,
          source: "mining",
          saidBy: forUserId,
        })
        .onConflictDoNothing()
        .returning({ id: aiFacts.id });
      return added.length;
    });
  }
  return asked;
}

export type FactAnswer = {
  id: string;
  answer: "yes" | "no";
  /** With a yes: what the person filled in or changed first, such as the chef it is about. */
  change?: FactInput;
};

/** The answer to a proposal, by the person who was asked. Somebody else gets the same words as for one that is gone. */
export async function decideFact(
  { id, answer, change }: FactAnswer,
  by: By,
): Promise<(Saved & { answer: "yes" }) | { ok: true; id: string; answer: "no" } | Refused> {
  const mine = and(thisFact(id), eq(aiFacts.status, "proposed"), eq(aiFacts.personalTo, by.userId));
  if (answer === "no") {
    const audit = await stampFromRequest({ userId: by.userId, action: "facts.refused", resource: "ai_facts", resourceId: id });
    const done = await withTx(async (tx) => {
      const now = new Date();
      const rows = await tx
        .update(aiFacts)
        .set({ status: "dismissed", decidedBy: by.userId, decidedAt: now, updatedAt: now })
        .where(mine)
        .returning({ id: aiFacts.id });
      if (rows.length > 0) await recordAuditCore(audit, tx);
      return rows.length > 0;
    });
    return done ? { ok: true, id, answer } : { ok: false, error: ANSWERED };
  }
  const [proposal] = await db.select().from(aiFacts).where(mine);
  if (!proposal) return { ok: false, error: ANSWERED };
  const { statement: text, chefId, clientId, effect, validUntil: until } = proposal;
  // Left out is as it was; null takes it off.
  const changed = Object.fromEntries(Object.entries(change ?? {}).filter(([, value]) => value !== undefined));
  const saved = await save({ text, chefId, clientId, effect, until, ...changed }, by, { proposal });
  return saved.ok ? { ...saved, answer } : saved;
}

/** Takes away what counts, with the same right as making it. It stays on record as withdrawn. */
export async function withdrawFact({ id }: { id: string }, by: By): Promise<{ ok: true } | Refused> {
  const counts = and(thisFact(id), eq(aiFacts.status, "active"), or(isNull(aiFacts.personalTo), eq(aiFacts.personalTo, by.userId)));
  const [fact] = await db.select().from(aiFacts).where(counts);
  if (!fact) return { ok: false, error: GONE };
  const right = missingRight(fact, by.rights);
  if (right) return { ok: false, error: right };
  const audit = await stampFromRequest({
    userId: by.userId,
    action: "facts.withdrawn",
    resource: "ai_facts",
    resourceId: fact.id,
    after: { kind: fact.kind, effect: fact.effect, chefId: fact.chefId, clientId: fact.clientId },
  });
  const done = await withTx(async (tx) => {
    await lockSubject(tx, fact);
    const rows = await tx.update(aiFacts).set({ status: "withdrawn", updatedAt: new Date() }).where(counts).returning({ id: aiFacts.id });
    if (rows.length > 0) await recordAuditCore(audit, tx);
    return rows.length > 0;
  });
  return done ? { ok: true } : { ok: false, error: GONE };
}

/** Which of the two is put back. */
export type FactDone = { id: string; did: "saved" | "withdrawn" };

/** Does something else stand in the place that this line had? */
async function placeTaken(tx: TxConn, line: AiFact): Promise<boolean> {
  const { id, kind, chefId, clientId, personalTo, statementNorm } = line;
  const same = and(
    isOrNull(aiFacts.chefId, chefId),
    isOrNull(aiFacts.clientId, clientId),
    isOrNull(aiFacts.personalTo, personalTo),
    eq(aiFacts.statementNorm, statementNorm),
    inArray(aiFacts.status, ["proposed", "active", "dismissed"]),
  );
  const rows = await tx
    .select({ id: aiFacts.id })
    .from(aiFacts)
    .where(and(ne(aiFacts.id, id), kind === "rule" ? or(same, standingRule(chefId!, clientId!)) : same))
    .limit(1);
  return rows.length > 0;
}

/** Is it still as `saveFact` or `withdrawFact` left it? Saying it once more counts as a change. */
const asLeft = ({ id, did }: FactDone, by: By) =>
  and(
    thisFact(id),
    or(isNull(aiFacts.personalTo), eq(aiFacts.personalTo, by.userId)),
    did === "withdrawn" ? eq(aiFacts.status, "withdrawn") : and(eq(aiFacts.status, "active"), eq(aiFacts.updatedAt, aiFacts.decidedAt)),
  );

/** With the same right as making it. */
export async function canUndoFact(which: FactDone, by: By): Promise<boolean> {
  const [fact] = await db.select().from(aiFacts).where(asLeft(which, by));
  return !!fact && missingRight(fact, by.rights) === null;
}

/**
 * Takes back what was saved or taken away, all of it or nothing. What a new line took the place of
 * stands again. False: it changed since then, or something else has its place.
 */
export async function undoFact(which: FactDone, by: By): Promise<boolean> {
  const [fact] = await db.select().from(aiFacts).where(asLeft(which, by));
  if (!fact || missingRight(fact, by.rights)) return false;
  const { kind, effect, chefId, clientId } = fact;
  const audit = await stampFromRequest({
    userId: by.userId,
    action: "facts.undone",
    resource: "ai_facts",
    resourceId: fact.id,
    after: { kind, effect, chefId, clientId, did: which.did },
  });
  try {
    await withTx(async (tx) => {
      await lockSubject(tx, fact);
      if ((await namesOf(tx, fact)).gone) throw new No(GONE);
      const now = new Date();
      const saved = which.did === "saved";
      if (!saved && (await placeTaken(tx, fact))) throw new No(GONE);
      const rows = await tx
        .update(aiFacts)
        .set({ status: saved ? "withdrawn" : "active", updatedAt: now })
        .where(asLeft(which, by))
        .returning({ id: aiFacts.id });
      if (rows.length === 0) throw new No(GONE);
      const before = saved ? await tx.select().from(aiFacts).where(and(eq(aiFacts.replacedBy, fact.id), eq(aiFacts.status, "replaced"))) : [];
      for (const old of before) {
        if (await placeTaken(tx, old)) throw new No(GONE);
        // A question that was answered with the new line is a question again.
        const status = old.decidedAt ? "active" : "proposed";
        await tx.update(aiFacts).set({ status, replacedBy: null, updatedAt: now }).where(eq(aiFacts.id, old.id));
      }
      await recordAuditCore(audit, tx);
    });
    return true;
  } catch (err) {
    if (err instanceof No) return false;
    throw err;
  }
}

/* ----- reading ------------------------------------------------------------------ */

const hasEnded = (fact: Pick<AiFact, "validUntil">, on = new Date()) => !!fact.validUntil && fact.validUntil < amsterdamDayKey(on);
const notEnded = (on = new Date()) => or(isNull(aiFacts.validUntil), gte(aiFacts.validUntil, amsterdamDayKey(on)));

export type FactRow = {
  id: string;
  kind: FactKind;
  status: AiFact["status"];
  /** Typed by a colleague: text by others for the assistant. */
  statement: string;
  effect: FactEffect | null;
  source: AiFact["source"];
  chef: { id: string; name: string } | null;
  client: { id: string; name: string } | null;
  /** Names. Null when that login is gone, or nobody decided yet. */
  saidBy: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  /** The last day it counts, as a day key. */
  validUntil: string | null;
  /** Its last day is over: it does not count any more. */
  ended: boolean;
  /** Time to ask "nog waar?". It keeps counting. */
  askAgain: boolean;
  /** This reader may change it or take it away. */
  mayChange: boolean;
};

const speaker = alias(users, "fact_said_by");
const decider = alias(users, "fact_decided_by");

/** Never without the reader: a preference or proposal is for one person, and a planner has no right to clients. */
async function rowsOf(where: SQL | undefined, reader: By): Promise<FactRow[]> {
  const may = (right: string) => (reader.rights.has(right) ? sql`true` : sql`false`);
  const rows = await db
    .select({
      fact: aiFacts,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      saidBy: sql<string | null>`coalesce(${speaker.name}, ${speaker.email})`,
      decidedBy: sql<string | null>`coalesce(${decider.name}, ${decider.email})`,
    })
    .from(aiFacts)
    .leftJoin(chefs, eq(chefs.id, aiFacts.chefId))
    .leftJoin(clients, eq(clients.id, aiFacts.clientId))
    .leftJoin(speaker, eq(speaker.id, aiFacts.saidBy))
    .leftJoin(decider, eq(decider.id, aiFacts.decidedBy))
    .where(
      and(
        where,
        isNull(chefs.deletedAt),
        isNull(clients.deletedAt),
        or(isNull(aiFacts.personalTo), eq(aiFacts.personalTo, reader.userId)),
        or(
          eq(aiFacts.kind, "preference"),
          and(eq(aiFacts.kind, "rule"), or(may("shifts.read"), may("shifts.write"))),
          and(
            eq(aiFacts.kind, "fact"),
            or(isNull(aiFacts.chefId), may("chefs.read")),
            or(isNull(aiFacts.clientId), may("clients.read")),
          ),
        ),
      ),
    )
    .orderBy(sql`coalesce(${aiFacts.decidedAt}, ${aiFacts.createdAt}) desc`, desc(aiFacts.id));
  return rows.map(({ fact, chefName, clientName, saidBy, decidedBy }) => ({
    id: fact.id,
    kind: fact.kind,
    status: fact.status,
    statement: fact.statement,
    effect: fact.effect,
    source: fact.source,
    chef: fact.chefId ? { id: fact.chefId, name: chefName! } : null,
    client: fact.clientId ? { id: fact.clientId, name: clientName! } : null,
    saidBy,
    decidedBy,
    decidedAt: fact.decidedAt,
    createdAt: fact.createdAt,
    validUntil: fact.validUntil,
    ended: hasEnded(fact),
    askAgain: !!fact.reviewAt && fact.reviewAt <= new Date(),
    mayChange: missingRight(fact, reader.rights) === null,
  }));
}

export type FactFilter = {
  chefId?: string;
  clientId?: string;
  kind?: FactKind;
  /** Default "active": what counts today. */
  status?: AiFact["status"];
  /** With "active": also what ended, so somebody can say it still holds. */
  withEnded?: boolean;
};

/**
 * What this reader may see, the newest first. Preferences and proposals are only ever the reader's own.
 */
export const listFacts = ({ chefId, clientId, kind, status = "active", withEnded }: FactFilter, reader: By): Promise<FactRow[]> =>
  rowsOf(
    and(
      eq(aiFacts.status, status),
      chefId ? eq(aiFacts.chefId, chefId) : undefined,
      clientId ? eq(aiFacts.clientId, clientId) : undefined,
      kind ? eq(aiFacts.kind, kind) : undefined,
      status === "active" && !withEnded ? notEnded() : undefined,
    ),
    reader,
  );

/** How many facts stand about each of these chefs and about this client. A rule is told elsewhere. */
export async function countFacts(chefIds: string[], clientId: string, { rights }: By): Promise<{ chefs: Map<string, number>; client: number }> {
  const aboutChefs = rights.has("chefs.read") && chefIds.length > 0 ? inArray(aiFacts.chefId, chefIds) : undefined;
  const aboutClient = rights.has("clients.read") ? and(eq(aiFacts.clientId, clientId), isNull(aiFacts.chefId)) : undefined;
  const which = or(aboutChefs, aboutClient);
  if (!which) return { chefs: new Map(), client: 0 };
  const rows = await db
    .select({ chefId: aiFacts.chefId, n: count() })
    .from(aiFacts)
    .where(and(eq(aiFacts.kind, "fact"), eq(aiFacts.status, "active"), or(isNull(aiFacts.clientId), eq(aiFacts.clientId, clientId)), notEnded(), which))
    .groupBy(aiFacts.chefId);
  return {
    chefs: new Map(rows.flatMap(({ chefId, n }) => (chefId ? [[chefId, n] as const] : []))),
    client: rows.find(({ chefId }) => chefId === null)?.n ?? 0,
  };
}

/** For the planning. Without the sentence: a label goes into the audit log and to the assistant. */
export type OfficeRule = { id: string; chefId: string; clientId: string; effect: FactEffect; decidedAt: Date; validUntil: string | null };

/** Does this rule say something about a shift that starts at `on`? */
export const ruleCountsOn = (rule: Pick<OfficeRule, "validUntil">, on: Date): boolean => !hasEnded(rule, on);

/**
 * The rules between these chefs and these clients that count on the Dutch day of `on`: the start of
 * the shift. For more shifts at once, ask for the first one and use `ruleCountsOn` per shift.
 */
export async function officeRules(conn: Conn, chefIds: string[], clientIds: string[], on: Date): Promise<OfficeRule[]> {
  if (chefIds.length === 0 || clientIds.length === 0) return [];
  const rows = await conn
    .select({
      id: aiFacts.id,
      chefId: aiFacts.chefId,
      clientId: aiFacts.clientId,
      effect: aiFacts.effect,
      decidedAt: aiFacts.decidedAt,
      validUntil: aiFacts.validUntil,
    })
    .from(aiFacts)
    .where(
      and(
        eq(aiFacts.kind, "rule"),
        eq(aiFacts.status, "active"),
        inArray(aiFacts.chefId, chefIds),
        inArray(aiFacts.clientId, clientIds),
        notEnded(on),
      ),
    )
    .orderBy(aiFacts.chefId, aiFacts.clientId);
  // A rule that counts has all of these: the table refuses one without.
  return rows as OfficeRule[];
}

/* ----- what already stands -------------------------------------------------------- */

export type Planned = {
  placementId: string;
  shiftId: string;
  startsAt: Date;
  endsAt: Date;
  /** "za 9 januari 2027, 17:00 tot 23:00 (bevestigd)" */
  line: string;
};

/**
 * The shifts of this chef at this client that are not over yet, the first one on top. A concept and an
 * offer count too. `until`: only what starts on or before that day.
 */
export async function plannedTogether(
  { chefId, clientId, until }: { chefId: string; clientId: string; until?: string | null },
  conn: Conn = db,
): Promise<Planned[]> {
  const rows = await conn
    .select({
      placementId: placements.id,
      status: placements.status,
      shiftId: shifts.id,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(
      and(
        eq(placements.chefId, chefId),
        eq(shifts.clientId, clientId),
        inArray(placements.status, ["draft", "proposed", "accepted", "confirmed"]),
        ne(shifts.status, "cancelled"),
        gt(shifts.endsAt, new Date()),
        until ? lt(shifts.startsAt, getDutchPeriod(until, until).endUtc) : undefined,
      ),
    )
    .orderBy(shifts.startsAt, placements.id);
  return rows.map(({ status, ...row }) => ({ ...row, line: plannedLine(row.startsAt, row.endsAt, status) }));
}

const plannedLine = (start: Date, end: Date, status: string) =>
  `${formatDutchDay(start, { weekday: "short", day: "numeric", month: "long", year: "numeric" })}, ` +
  `${formatDutchTime(start)} tot ${formatDutchTime(end)} (${formatPlacementStatus(status).toLowerCase()})`;

/** Gladly says nothing against what stands. */
const plannedFor = ({ chefId, clientId, effect, validUntil }: Line): Promise<Planned[]> =>
  chefId && clientId && (effect === "block" || effect === "penalty")
    ? plannedTogether({ chefId, clientId, until: validUntil })
    : Promise.resolve([]);
