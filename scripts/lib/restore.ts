/** Puts a backup file (workers/_backup.ts) back into a database. Used by scripts/restore-backup.ts. */
import { sql } from "drizzle-orm";

import type { TxConn } from "@/lib/db/tx";

import type { BackupFile } from "../../workers/_backup";

export type Report = {
  tables: { table: string; inBackup: number; inDatabase: number }[];
  /** Tables or columns with data in the backup that this database does not know. */
  unknown: string[];
  written: boolean;
  /** Relations with rows that point to nothing. */
  broken: string[];
};

const name = (s: string) => sql.identifier(s);

/**
 * Without `execute` this only compares. With it, everything in the public schema is replaced.
 * Run it inside one transaction: it goes through completely or not at all.
 */
export async function restore(tx: TxConn, backup: BackupFile, { execute }: { execute: boolean }): Promise<Report> {
  const rowsOf = async <T>(query: ReturnType<typeof sql>) => (await tx.execute(query)).rows as unknown as T[];

  const known = new Map<string, Set<string>>();
  for (const { t, c } of await rowsOf<{ t: string; c: string }>(sql`
    SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
    JOIN information_schema.tables USING (table_schema, table_name)
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)) {
    known.set(t, (known.get(t) ?? new Set()).add(c));
  }

  const report: Report = { tables: [], unknown: [], written: false, broken: [] };
  const columns = new Map<string, string[]>();
  for (const { table, rows, data } of backup.tables) {
    const target = known.get(table);
    if (!target) {
      if (rows > 0) report.unknown.push(table);
      continue;
    }
    const [first] = JSON.parse(data) as Record<string, unknown>[];
    const inBackup = Object.keys(first ?? {});
    report.unknown.push(...inBackup.filter((c) => !target.has(c)).map((c) => `${table}.${c}`));
    columns.set(table, inBackup);
    const [now] = await rowsOf<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${name(table)}`);
    report.tables.push({ table, inBackup: rows, inDatabase: now!.n });
  }
  if (!execute) return report;
  if (report.unknown.length > 0) {
    throw new Error(`Deze database mist: ${report.unknown.join(", ")}. Draai eerst alle migraties.`);
  }

  // The tables point to each other in circles, so the relations go off and come back checked.
  const relations = await rowsOf<{ t: string; c: string; def: string }>(sql`
    SELECT conrelid::regclass::text AS t, conname AS c, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`);
  for (const r of relations) await tx.execute(sql`ALTER TABLE ${sql.raw(r.t)} DROP CONSTRAINT ${name(r.c)}`);
  await tx.execute(sql`TRUNCATE ${sql.join([...known.keys()].map(name), sql`, `)}`);

  for (const { table, rows, data } of backup.tables) {
    if (rows === 0) continue;
    const list = sql.join(columns.get(table)!.map(name), sql`, `);
    await tx.execute(sql`
      INSERT INTO ${name(table)} (${list})
      SELECT ${list} FROM jsonb_populate_recordset(NULL::${name(table)}, ${data}::jsonb)`);
    const [now] = await rowsOf<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${name(table)}`);
    if (now!.n !== rows) throw new Error(`${table}: ${now!.n} rijen teruggezet, ${rows} verwacht.`);
  }

  for (const r of relations) {
    await tx.execute(sql`ALTER TABLE ${sql.raw(r.t)} ADD CONSTRAINT ${name(r.c)} ${sql.raw(r.def)} NOT VALID`);
    await tx
      .transaction((inner) => inner.execute(sql`ALTER TABLE ${sql.raw(r.t)} VALIDATE CONSTRAINT ${name(r.c)}`))
      .catch(() => report.broken.push(`${r.t}: ${r.c}`));
  }
  return { ...report, written: true };
}
