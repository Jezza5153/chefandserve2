/**
 * PR-AVG-2: erasure engine (art. 17 right to be forgotten).
 *
 *   previewUserErasure(subject) → what goes, what is emptied and what stays
 *   eraseUserData(...)          → execute (identity-gated), write a tombstone
 *
 * What is erased and what stays, table by table, is in `privacy-register.ts`.
 *
 * Safe to run again. Files go first: they cannot be part of a transaction, and deleting one twice
 * does no harm. Then everything in the database goes in one transaction, so it is all or nothing.
 * A file that could not be deleted, or that arrived in between, keeps its row, and the request stays
 * open until a next run gets rid of it.
 */
import { and, asc, eq, getTableColumns, gt, inArray, isNotNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { getTableConfig, type PgColumn } from "drizzle-orm/pg-core";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, privacyErasureTombstones, privacyRequests, shiftHours, shifts, users } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { lockChefs } from "@/lib/domain/placement-guard";
import { createNotification } from "@/lib/integrations";

import { deleteObject, exportFolder, listObjects, reportFolder } from "./privacy-files";
import {
  findRows,
  legalHolds,
  mentionPattern,
  mentions,
  NO_PERSON,
  otherwiseKept,
  REGISTER,
  requestsOf,
  untouched,
  type LegalHold,
  type Rule,
} from "./privacy-register";
import { oneOf, resolveSubject, tombstoneHash, type DataSubject } from "./privacy-subject";

/* ----- files --------------------------------------------------------------- */

const fileColumn = (rule: Rule) => getTableColumns(rule.table)[rule.file!]!;

/** Files with a row in the database: those that must go and those that stay with their row. */
async function filesOf(p: DataSubject, conn: typeof db | TxConn = db): Promise<{ go: Set<string>; stay: Set<string> }> {
  const go = new Set<string>();
  const stay = new Set<string>();
  for (const rule of REGISTER) {
    const where = rule.file && rule.rows(p);
    if (!where) continue;
    const kept = untouched(rule, p) ?? sql`false`;
    const rows = await conn
      .select({ key: sql<string>`${fileColumn(rule)}`, kept: sql<boolean>`(${kept}) is true` })
      .from(rule.table)
      .where(and(where, isNotNull(fileColumn(rule))));
    for (const row of rows) (row.kept ? stay : go).add(row.key);
  }
  return { go, stay };
}

/** Delete them all. Returns what went, and the addresses that are still there. */
async function deleteFiles(
  p: DataSubject,
  storage: { remove: (key: string) => Promise<void>; list: (prefix: string) => Promise<string[]> },
): Promise<{ gone: Set<string>; failed: Set<string> }> {
  const { go: keys, stay } = await filesOf(p);
  const gone = new Set<string>();
  const failed = new Set<string>();
  // Uploads that never got a row, or lost it: everything in the folders of this person.
  const requests = await db.select({ id: privacyRequests.id }).from(privacyRequests).where(requestsOf(p));
  const folders = [
    ...p.chefIds.map((id) => `chefs/${id}/`),
    ...requests.map((r) => exportFolder(r.id)),
    // Every report about the chefs names all of them. A new one is made in a minute.
    ...(p.chefIds.length > 0 ? [reportFolder("chefs")] : []),
  ];
  for (const folder of folders) {
    try {
      for (const key of await storage.list(folder)) if (!stay.has(key)) keys.add(key);
    } catch {
      failed.add(folder);
    }
  }
  for (const key of keys) {
    try {
      await storage.remove(key).catch(() => storage.remove(key));
      gone.add(key);
    } catch {
      failed.add(key);
    }
  }
  return { gone, failed };
}

/* ----- preview ------------------------------------------------------------- */

export type ErasurePlanItem = {
  table: string;
  label: string;
  count: number;
  action: "leegmaken" | "verwijderen";
};

export type ErasurePreview = {
  willErase: ErasurePlanItem[];
  willRetain: LegalHold[];
  /** What else stays, and why. */
  alsoKept: { label: string; why: string }[];
  warnings: string[];
  documentCount: number;
};

export async function previewUserErasure(subject: DataSubject): Promise<ErasurePreview> {
  const found = await findRows(subject);
  const { go } = await filesOf(subject);
  return {
    willErase: found
      .filter((f) => f.rule.erase && f.erase > 0)
      .map((f) => ({
        table: f.name,
        label: f.rule.label,
        count: f.erase,
        action: f.rule.erase === "delete" ? "verwijderen" : "leegmaken",
      })),
    willRetain: legalHolds(found),
    alsoKept: otherwiseKept(found),
    warnings: await warningsFor(subject),
    documentCount: go.size,
  };
}

/** What a person has to know or do first, because afterwards it cannot be found back. */
async function warningsFor(p: DataSubject): Promise<string[]> {
  const warnings: string[] = [];
  if (p.kind === "unknown") {
    warnings.push("Geen gekoppeld chef- of klantprofiel gevonden. Controleer of het mailadres klopt.");
  }
  if (p.chefIds.length > 1 || p.clientIds.length > 1 || p.userIds.length > 1) {
    warnings.push(
      `Bij deze persoon horen ${p.chefIds.length} chefprofielen, ${p.clientIds.length} klanten en ${p.userIds.length} accounts. Ze worden allemaal gewist. Klopt dat niet, stop dan.`,
    );
  }
  const names = [...p.names, ...p.sharedNames];
  if (names.length > 1) {
    warnings.push(
      `Deze namen horen bij het account of het mailadres van deze persoon: ${names.join(", ")}. Is een ervan van een collega die hetzelfde mailadres gebruikt, stop dan.`,
    );
  }
  if (p.chefIds.length > 0) {
    const [ahead] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(
        and(
          oneOf(placements.chefId, p.chefIds),
          inArray(placements.status, ["draft", "proposed", "accepted", "confirmed"]),
          gt(shifts.startsAt, new Date()),
        ),
      );
    if (ahead!.n > 0) {
      warnings.push(
        `Deze chef staat nog op ${ahead!.n} diensten die moeten komen. Regel eerst vervanging: daarna staat er geen naam meer bij.`,
      );
    }
    const [unpaid] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(shiftHours)
      .where(
        and(
          oneOf(shiftHours.chefId, p.chefIds),
          notInArray(shiftHours.status, ["exported", "void"]),
        ),
      );
    if (unpaid!.n > 0) {
      warnings.push(
        `Van ${unpaid!.n} diensten zijn de uren niet via de loonadministratie verwerkt. Kijk eerst of alles is betaald: het rekeningnummer en het BSN worden gewist.`,
      );
    }
  }
  if (p.clientIds.length > 0) {
    warnings.push(
      "Het bedrijf blijft klant, zonder contactpersoon, mailadres, telefoonnummer en factuuradres. Vul daarna een nieuwe contactpersoon in, anders komt er geen mail meer aan.",
    );
  }
  if (p.sharedNames.length > 0) {
    warnings.push(
      `De naam ${p.sharedNames.join(" of ")} komt ook voor in de naam van iemand anders of van een bedrijf. In notities en berichten blijft deze naam daarom staan. Zoek zelf op of er iets over deze persoon tussen staat, en of het niet om een tweede profiel van dezelfde persoon gaat.`,
    );
  } else {
    warnings.push(
      "De volledige naam, het mailadres en het telefoonnummer worden ook uit notities en berichten gehaald. Een losse voornaam herkennen we niet: kijk die notities zelf na.",
    );
  }
  warnings.push(
    "De aanvrager krijgt hier geen bericht van, en daarna is het adres weg. Noteer het nu en laat zelf weten wat er is gewist en wat er blijft.",
  );
  return warnings;
}

/* ----- execute ------------------------------------------------------------- */

export type ErasureResult =
  | {
      ok: true;
      outcome: "fulfilled" | "partially_fulfilled";
      /** False: some files are still there, the request stays open. */
      finished: boolean;
      retained: LegalHold[];
      failedDocuments: number;
      tombstoneId: string;
    }
  | { ok: false; error: string };

export async function eraseUserData(args: {
  requestId: string;
  actorId: string;
  reason: string;
  /** Test seam: injected so a test can simulate the storage. */
  deleteObjectFn?: (key: string) => Promise<void>;
  listObjectsFn?: (prefix: string) => Promise<string[]>;
}): Promise<ErasureResult> {
  await assertImpersonationAllowed();
  const reason = args.reason.trim();
  if (!reason) return { ok: false, error: "Reden is verplicht." };

  const [req] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.id, args.requestId))
    .limit(1);
  if (!req) return { ok: false, error: "Verzoek niet gevonden." };
  if (req.identityStatus !== "verified")
    return { ok: false, error: "Identiteit is niet geverifieerd — verwijdering geblokkeerd." };
  if (req.status !== "pending" && req.status !== "in_progress")
    return { ok: false, error: "Verzoek is al afgehandeld." };

  const subject = await resolveSubject(req);
  const found = await findRows(subject);
  const retained = legalHolds(found);
  const { gone, failed } = await deleteFiles(subject, {
    remove: args.deleteObjectFn ?? deleteObject,
    list: args.listObjectsFn ?? (args.deleteObjectFn ? async () => [] : listObjects),
  });

  const stamp = await stampFromRequest({
    userId: args.actorId,
    action: "privacy.erasure_executed",
    resource: "privacy_requests",
    resourceId: args.requestId,
  });

  let done: { outcome: "fulfilled" | "partially_fulfilled"; finished: boolean; tombstoneId: string } | null;
  try {
    done = await withTx(async (tx) => {
      const { rows } = await tx.execute(
        sql`select status from privacy_requests where id = ${args.requestId} for update`,
      );
      if (rows[0]?.status !== "pending" && rows[0]?.status !== "in_progress") return null;

      await holdPerson(tx, subject);
      for (const key of (await filesOf(subject, tx)).go) if (!gone.has(key)) failed.add(key);
      const finished = failed.size === 0;
      const outcome = retained.length > 0 || !finished ? "partially_fulfilled" : "fulfilled";

      await erasePersonRows(tx, subject, failed);
      const tombstoneId = await writeTombstones(tx, { subject, retained, reason, actorId: args.actorId, req });
      await tx
        .update(privacyRequests)
        .set({
          status: finished ? outcome : "in_progress",
          handledBy: args.actorId,
          decisionNotes: decisionNotes(retained, otherwiseKept(found), failed.size),
          updatedAt: new Date(),
        })
        .where(eq(privacyRequests.id, args.requestId));
      await recordAuditCore(
        {
          ...stamp,
          action: outcome === "fulfilled" ? "privacy.erasure_executed" : "privacy.erasure_partial",
          after: {
            outcome,
            finished,
            failedDocuments: failed.size,
            erased: found.filter((f) => f.rule.erase && f.erase > 0).map((f) => `${f.name}:${f.erase}`),
            retained: retained.map((h) => `${h.entityType}:${h.count}`),
          },
        },
        tx,
      );
      return { outcome, finished, tombstoneId };
    });
  } catch (err) {
    console.error("[privacy-erasure] rolled back:", err instanceof Error ? err.message : "unknown");
    return {
      ok: false,
      error: "Het wissen is niet gelukt. In de administratie is niets gewijzigd; documenten kunnen al weg zijn. Probeer het opnieuw: dan gaat het verder.",
    };
  }
  if (!done) return { ok: false, error: "Verzoek is al afgehandeld." };

  if (!done.finished) {
    await createNotification({
      userId: args.actorId,
      type: "erasure_r2_failure",
      title: "Nog niet alle bestanden zijn gewist",
      body: `${failed.size} bestand(en) konden niet uit de opslag worden verwijderd. Het verzoek blijft open. Probeer het later opnieuw.`,
      actionUrl: `/admin/system/privacy-requests/${args.requestId}`,
      entityType: "privacy_requests",
      entityId: args.requestId,
    });
  }
  return { ok: true, ...done, retained, failedDocuments: failed.size };
}

/**
 * A new line about somebody holds on to their row. So whoever is saving one is done first, and that line
 * goes along. Whoever comes later waits, and can see then that a chef is gone (`deleted_at`).
 * The chefs first, as everybody locks them.
 */
async function holdPerson(tx: TxConn, p: DataSubject): Promise<void> {
  await lockChefs(tx, p.chefIds);
  await tx.select({ id: chefs.id }).from(chefs).where(oneOf(chefs.id, p.chefIds)).orderBy(asc(chefs.id)).for("update");
  await tx.select({ id: clients.id }).from(clients).where(oneOf(clients.id, p.clientIds)).orderBy(asc(clients.id)).for("update");
  await tx.select({ id: users.id }).from(users).where(oneOf(users.id, p.userIds)).orderBy(asc(users.id)).for("update");
}

/** Erase everything in the database about this person. Rows with one of these files keep the file's address. */
export async function erasePersonRows(tx: TxConn, p: DataSubject, filesLeft: Set<string>): Promise<void> {
  await eraseRowVectors(tx, p); // first: the text still says which rows mention the person
  for (const rule of REGISTER) {
    const rows = rule.rows(p);
    const stay = untouched(rule, p);
    if (rows && rule.erase) {
      const mine = and(rows, stay && sql`(${stay}) is not true`)!;
      const waiting = rule.file && filesLeft.size > 0 && oneOf(fileColumn(rule), [...filesLeft]);
      if (waiting && Object.keys(rule.untilFileIsGone!).length > 0) {
        await tx.update(rule.table).set(rule.untilFileIsGone!).where(and(mine, waiting));
      }
      const now = waiting ? and(mine, sql`(${waiting}) is not true`) : mine;
      if (rule.erase === "delete") await tx.delete(rule.table).where(now);
      else await tx.update(rule.table).set(rule.erase).where(now);
    }
    for (const step of rule.also ?? []) {
      const where = step.rows(p);
      if (where) await tx.update(rule.table).set(step.set(p)).where(where);
    }
  }
  for (const rule of REGISTER) if (!rule.asIs) await removeMentions(tx, rule, p);
  for (const { table } of NO_PERSON) await removeMentions(tx, { table }, p);
  await eraseSearchVectors(tx, p);
}

type TextIn = Pick<Rule, "table"> & Partial<Rule>;

/** Take the name, address and number of this person out of free text in one table. */
async function removeMentions(tx: TxConn, rule: TextIn, p: DataSubject): Promise<void> {
  const hits: SQL[] = [];
  const values: Record<string, SQL> = {};
  for (const [key, column] of freeText(rule)) {
    const type = column.getSQLType();
    const { words, numbers } = mentionPattern(p, type === "jsonb");
    const pattern = [words, numbers].filter(Boolean).join("|");
    if (!pattern) return;
    hits.push(sql`${column}::text ~* ${pattern}`);
    const clean = (text: SQL, number: string) => {
      if (words) text = sql`regexp_replace(${text}, ${words}, '***', 'gi')`;
      return numbers ? sql`regexp_replace(${text}, ${numbers}, ${number}, 'gi')` : text;
    };
    // In JSON a phone number can stand without quotes; a 0 is right there and inside text.
    if (type === "jsonb") values[key] = sql`${clean(sql`${column}::text`, "0")}::jsonb`;
    else if (type === "text[]") values[key] = sql`case when ${column} is not null then array(select ${clean(sql`word`, "***")} from unnest(${column}) word) end`;
    else values[key] = clean(sql`${column}`, "***");
  }
  if (hits.length === 0) return;
  const stay = rule.rows && untouched(rule as Rule, p);
  await tx
    .update(rule.table)
    .set(values)
    .where(and(or(...hits), stay && sql`(${stay}) is not true`));
}

/** Text a person wrote or a machine filled in; not keys, links and names of the row itself. */
export function freeText(rule: TextIn): [string, PgColumn][] {
  const { foreignKeys, indexes, primaryKeys, uniqueConstraints } = getTableConfig(rule.table);
  const fixed = new Set<string>([
    ...foreignKeys.flatMap((k) => k.reference().columns.map((c) => c.name)),
    ...primaryKeys.flatMap((k) => k.columns.map((c) => c.name)),
    ...uniqueConstraints.flatMap((k) => k.columns.map((c) => c.name)),
    ...indexes.filter((i) => i.config.unique).flatMap((i) => i.config.columns.map((c) => ("name" in c ? String(c.name) : ""))),
  ]);
  return Object.entries(getTableColumns(rule.table)).filter(
    ([key, c]) =>
      ["text", "jsonb", "text[]"].includes(c.getSQLType()) &&
      !c.primary &&
      !c.isUnique &&
      !fixed.has(c.name) &&
      !rule.own?.includes(key) &&
      key !== rule.file,
  );
}

/** The search index of the assistant. Made by hand, so it is not in the schema and may be absent. */
async function eraseSearchVectors(tx: TxConn, p: DataSubject): Promise<void> {
  const { rows } = await tx.execute(sql`select to_regclass('public.ai_embeddings') is not null as present`);
  if (!rows[0]?.present) return;
  const { words, numbers } = mentionPattern(p);
  const pattern = [words, numbers].filter(Boolean).join("|");
  const scopes = [...p.chefIds.map((id) => `chefId:${id}`), ...p.clientIds.map((id) => `clientId:${id}`)];
  const where = or(
    oneOf(sql`tenant_scope`, scopes),
    oneOf(sql`source_pk`, p.entityIds),
    pattern ? sql`chunk_text ~* ${pattern}` : undefined,
  );
  if (where) await tx.execute(sql`delete from ai_embeddings where ${where}`);
}

/**
 * What a chef, client or shift keeps to be found by meaning. Made by hand as well, so only where the
 * columns exist. The nightly refresh makes it again from the text that is left.
 */
async function eraseRowVectors(tx: TxConn, p: DataSubject): Promise<void> {
  const { rows } = await tx.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public' and column_name in ('embedding', 'embedded_text_hash', 'embedded_at')`);
  const theirs: [Rule["table"], SQL][] = [
    [chefs, oneOf(chefs.id, p.chefIds)],
    [clients, oneOf(clients.id, p.clientIds)],
    [shifts, oneOf(shifts.clientId, p.clientIds)],
  ];
  for (const [table, own] of theirs) {
    const made = rows.filter((r) => r.table_name === getTableConfig(table).name);
    if (made.length === 0) continue;
    const rule = REGISTER.find((r) => r.table === table) ?? { table };
    const empty = made.map((r) => sql`${sql.identifier(String(r.column_name))} = null`);
    const where = or(own, ...freeText(rule).map(([, column]) => mentions(column, p)));
    await tx.execute(sql`update ${table} set ${sql.join(empty, sql`, `)} where ${where}`);
  }
}

/** Proof, and the way to recognise this person when a form or a back-up brings them back. Once per request. */
async function writeTombstones(
  tx: TxConn,
  args: {
    subject: DataSubject;
    retained: LegalHold[];
    reason: string;
    actorId: string;
    req: typeof privacyRequests.$inferSelect;
  },
): Promise<string> {
  const { subject: p, req } = args;
  const [earlier] = await tx
    .select({ id: privacyErasureTombstones.id })
    .from(privacyErasureTombstones)
    .where(eq(privacyErasureTombstones.privacyRequestId, req.id))
    .limit(1);
  if (earlier) return earlier.id;

  // One row holds one address, one account and one profile of each kind.
  const count = Math.max(1, p.emails.length, p.userIds.length, p.chefIds.length, p.clientIds.length);
  const rows = await tx
    .insert(privacyErasureTombstones)
    .values(
      Array.from({ length: count }, (_, i) => ({
        privacyRequestId: req.id,
        originalUserId: p.userIds[i] ?? null,
        originalChefId: p.chefIds[i] ?? null,
        originalClientId: p.clientIds[i] ?? null,
        hashedEmail: tombstoneHash(p.emails[i]),
        requesterKind: req.requesterKind ?? null,
        erasedBy: args.actorId,
        reason: args.reason,
        retainedEntitiesSummary: args.retained.map((h) => ({
          entityType: h.entityType,
          count: h.count,
          retainUntil: h.retainUntil?.toISOString() ?? null,
          reason: h.reason,
        })),
      })),
    )
    .returning({ id: privacyErasureTombstones.id });
  return rows[0]!.id;
}

function decisionNotes(retained: LegalHold[], other: { label: string; why: string }[], failedFiles: number): string {
  const parts = ["Gegevens verwijderd op verzoek (art. 17 AVG)."];
  if (retained.length > 0) {
    parts.push(`Bewaard door een wettelijke plicht: ${retained.map((h) => `${h.label} (${h.count})`).join(", ")}.`);
  }
  if (other.length > 0) parts.push(`Ook bewaard: ${other.map((o) => `${o.label} (${o.why})`).join(" ")}`);
  if (failedFiles > 0) parts.push(`Nog niet klaar: ${failedFiles} bestand(en) staan nog in de opslag.`);
  return parts.join(" ");
}
