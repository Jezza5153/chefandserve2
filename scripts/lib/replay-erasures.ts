/**
 * Erases again whoever was erased before, after an older backup brought them back.
 * Used by scripts/replay-erasure-tombstones.ts. What goes and what stays is decided by the same list
 * and the same function as the erasure itself (src/lib/domain/privacy-{register,erasure}.ts).
 *
 * A tombstone holds the ids of somebody's account and profiles and a hash of each mail address.
 * Data that is newer than the erasure is left alone: somebody can sign up again, and a client can
 * have a new contact person.
 */
import { asc, eq, getTableColumns, isNotNull, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import { recordAuditCore } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, clients, privacyErasureTombstones, privacyRequests, users } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { erasePersonRows } from "@/lib/domain/privacy-erasure";
import { findRows, REGISTER, type Rule } from "@/lib/domain/privacy-register";
import { isErasedMail, oneOf, resolveSubject, tombstoneHash, type DataSubject } from "@/lib/domain/privacy-subject";

export type ReplayReport = {
  /** People on record as erased. */
  erased: number;
  /** Of these, how many are in this data again. */
  back: number;
  /** Rows of theirs that are deleted or emptied, per table. */
  rows: Record<string, number>;
  /** Mail addresses in this data that belong to somebody who was erased. */
  addresses: number;
  /** People who are not back, but whose address is on something newer than the erasure. That is left alone. */
  newer: number;
  /** People who are back and also have something newer. It cannot be told apart, so it goes along. */
  mixed: number;
  /** The address on a request does not fit its tombstone: people can be missed. */
  wrongSecret: boolean;
  /** Erased people whose request is still open here: files can be left in storage. */
  open: number;
};

type Tombstone = typeof privacyErasureTombstones.$inferSelect;
type Address = { email: string; oldest: Date; newest: Date };

const present = <T>(values: (T | null | undefined)[]) => [...new Set(values.filter((v): v is T => v != null))];
const ruleOf = (table: Rule["table"]) => REGISTER.find((r) => r.table === table)!;

/** The columns that say whose row it is by mail address, except where the row has to stay as it is. */
const addressColumns = REGISTER.flatMap((rule) =>
  rule.erase ? (rule.own ?? []).filter((key) => /email$/i.test(key)).map((key) => ({ rule, key })) : [],
);

/** Every mail address in this data under its hash, with the first and the last time it was written. */
async function addressBook(): Promise<Map<string, Address>> {
  const parts = addressColumns.map(({ rule, key }) => {
    const { [key]: email, updatedAt, createdAt } = getTableColumns(rule.table) as Record<string, PgColumn>;
    return sql`select lower(trim(${email})) as email, ${updatedAt ?? createdAt} as at from ${rule.table} where ${email} is not null`;
  });
  const { rows } = await db.execute(
    sql`select email, min(at)::text as oldest, max(at)::text as newest from (${sql.join(parts, sql` union all `)}) a group by email`,
  );
  const book = new Map<string, Address>();
  for (const row of rows) {
    const email = String(row.email);
    const hash = isErasedMail(email) ? null : tombstoneHash(email);
    if (hash) book.set(hash, { email, oldest: new Date(String(row.oldest)), newest: new Date(String(row.newest)) });
  }
  return book;
}

/** This row still holds something that an erasure takes away. */
function notEmptied(table: Rule["table"]): SQL {
  const columns = getTableColumns(table);
  return or(
    ...Object.entries(ruleOf(table).erase as Record<string, unknown>).flatMap(([key, value]) =>
      value === null ? [isNotNull(columns[key]!)] : typeof value === "string" ? [sql`${columns[key]!} is distinct from ${value}`] : [],
    ),
  )!;
}

async function isBack(ids: Pick<DataSubject, "userIds" | "chefIds" | "clientIds">, erasedAt: Date): Promise<boolean> {
  const { rows } = await db.execute(sql`select
    exists (select 1 from ${users} where ${oneOf(users.id, ids.userIds)} and (${notEmptied(users)}))
    or exists (select 1 from ${chefs} where ${oneOf(chefs.id, ids.chefIds)} and (${notEmptied(chefs)}))
    or exists (select 1 from ${clients} where ${oneOf(clients.id, ids.clientIds)} and (${notEmptied(clients)})
      and ${clients.updatedAt} < ${erasedAt.toISOString()}) as back`);
  return rows[0]!.back === true;
}

function merge(all: DataSubject[]): DataSubject {
  const every = (key: "userIds" | "chefIds" | "clientIds" | "emails" | "phones" | "names" | "sharedNames" | "entityIds") =>
    present(all.flatMap((p) => p[key]));
  // Looked up by one address, a name can seem to be somebody else's while it is on their own profile.
  const names = every("names");
  return {
    ...all[0]!,
    userIds: every("userIds"),
    chefIds: every("chefIds"),
    clientIds: every("clientIds"),
    emails: every("emails"),
    phones: every("phones"),
    names,
    sharedNames: every("sharedNames").filter((n) => !names.includes(n)),
    entityIds: every("entityIds"),
  };
}

/** The person behind one erasure, as they are in this data. */
async function personBehind(stones: Tombstone[], book: Map<string, Address>): Promise<DataSubject> {
  const { privacyRequestId, erasedAt } = stones[0]!;
  const known = present(stones.map((t) => t.hashedEmail)).flatMap((h) => book.get(h) ?? []);
  const emails = known.filter((a) => a.oldest < erasedAt).map((a) => a.email);

  const id = privacyRequestId ?? undefined;
  const request = id ? await db.query.privacyRequests.findFirst({ where: eq(privacyRequests.id, id) }) : undefined;
  const asked = request?.requesterEmail?.trim().toLowerCase();
  // The address on the request can stand in notes only. Not when it belongs to something newer.
  if (asked && !known.some((a) => a.email === asked)) emails.push(asked);

  const nobody = { id, userId: null, requesterEmail: null };
  const found = [await resolveSubject({ ...nobody, requesterName: request?.requesterName, requesterPhone: request?.requesterPhone })];
  for (const userId of present(stones.map((t) => t.originalUserId))) {
    if (!found.some((p) => p.userIds.includes(userId))) found.push(await resolveSubject({ ...nobody, userId }));
  }
  for (const requesterEmail of emails) {
    if (!found.some((p) => p.emails.includes(requesterEmail))) found.push(await resolveSubject({ ...nobody, requesterEmail }));
  }

  // A request that is gone leaves only ids, and a profile can be without an account and an address.
  const person = merge(found);
  const chefIds = present([...person.chefIds, ...stones.map((t) => t.originalChefId)]);
  const clientIds = present([...person.clientIds, ...stones.map((t) => t.originalClientId)]);
  return { ...person, chefIds, clientIds, entityIds: present([...person.entityIds, ...chefIds]) };
}

/** Without `execute` this only counts. It can run again: whoever is gone is not counted a second time. */
export async function replayErasures({ execute }: { execute: boolean }): Promise<ReplayReport> {
  // Any address will do: without the secret nobody is recognised by address.
  if (!tombstoneHash("a@b.nl")) throw new Error("RATE_LIMIT_HASH_SECRET ontbreekt. Gebruik die van productie.");

  const stones = await db
    .select()
    .from(privacyErasureTombstones)
    .orderBy(asc(privacyErasureTombstones.erasedAt), asc(privacyErasureTombstones.id));
  const people = new Map<string, Tombstone[]>();
  for (const t of stones) {
    // One erasure writes all its lines at one moment.
    const key = t.privacyRequestId ?? t.erasedAt.toISOString();
    people.set(key, [...(people.get(key) ?? []), t]);
  }

  const report: ReplayReport = { erased: people.size, back: 0, rows: {}, addresses: 0, newer: 0, mixed: 0, wrongSecret: false, open: 0 };
  for (const mine of people.values()) {
    const { privacyRequestId, erasedAt } = mine[0]!;
    const book = await addressBook();
    const addresses = present(mine.map((t) => t.hashedEmail)).flatMap((h) => book.get(h) ?? []);
    const ids = {
      userIds: present(mine.map((t) => t.originalUserId)),
      chefIds: present(mine.map((t) => t.originalChefId)),
      clientIds: present(mine.map((t) => t.originalClientId)),
    };
    report.addresses += addresses.length;
    const back = addresses.some((a) => a.oldest < erasedAt) || (await isBack(ids, erasedAt));
    if (addresses.some((a) => a.newest >= erasedAt)) report[back ? "mixed" : "newer"]++;
    if (!back) continue;

    const person = await personBehind(mine, book);
    const found = (await findRows(person)).filter((f) => f.rule.erase && f.erase > 0);
    report.back++;
    for (const f of found) report.rows[f.name] = (report.rows[f.name] ?? 0) + f.erase;
    if (!execute) continue;
    await withTx(async (tx) => {
      await erasePersonRows(tx, person, new Set());
      await recordAuditCore(
        {
          action: "privacy.erasure_replayed",
          resource: "privacy_requests",
          resourceId: privacyRequestId,
          after: { erased: found.map((f) => `${f.name}:${f.erase}`) },
        },
        tx,
      );
    });
  }

  const requestIds = present(stones.map((t) => t.privacyRequestId));
  const requests = await db
    .select({ id: privacyRequests.id, status: privacyRequests.status, email: privacyRequests.requesterEmail })
    .from(privacyRequests)
    .where(oneOf(privacyRequests.id, requestIds));
  const fits = requests.flatMap((r) => {
    const hashes = present(stones.filter((t) => t.privacyRequestId === r.id).map((t) => t.hashedEmail));
    return r.email && hashes.length > 0 ? [hashes.includes(tombstoneHash(r.email)!)] : [];
  });
  report.wrongSecret = fits.length > 0 && !fits.includes(true);
  report.open = requests.filter((r) => r.status === "pending" || r.status === "in_progress").length;
  return report;
}

/** For the screen: numbers only, never a name or an address. */
export function describe(report: ReplayReport, execute: boolean): string {
  const tables = Object.entries(report.rows).sort(([, a], [, b]) => b - a);
  const lines = [
    `Eerder gewist: ${report.erased}. Daarvan weer aanwezig in deze database: ${report.back}.`,
    ...tables.map(([table, n]) => `  ${table}: ${n}`),
  ];
  if (report.newer > 0) {
    lines.push(`Van ${report.newer} gewiste personen staat het adres bij iets dat nieuwer is dan het wissen. Dat blijft staan.`);
  }
  if (report.mixed > 0) {
    lines.push(`Bij ${report.mixed} van hen staat ook iets dat nieuwer is dan het wissen, zoals een nieuwe aanmelding. Dat ${execute ? "is mee gewist" : "gaat mee"}.`);
  }
  if (report.wrongSecret || (report.back > 0 && report.addresses === 0)) {
    lines.push("Geen enkel mailadres is herkend. Is RATE_LIMIT_HASH_SECRET wel die van productie?");
  }
  if (report.open > 0) {
    lines.push(`Bij ${report.open} verzoeken is het wissen nog niet afgerond. Open ze in het beheer en wis opnieuw: dan gaan ook de bestanden weg.`);
  }
  if (report.back === 0) lines.push(report.wrongSecret ? "Zo is niet te zeggen of er iets te doen is." : "Er is niets te doen.");
  else lines.push(execute ? "Opnieuw gewist." : "Er is niets veranderd. Met --execute worden ze opnieuw gewist.");
  return lines.join("\n");
}
