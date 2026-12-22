/**
 * The backup itself: read every table, encrypt, store, read back, clean up.
 * `backup.ts` runs it every night, `scripts/restore-backup.ts` puts a file back.
 *
 * Why not pg_dump: it is not on Railway, and it must match the server's version. This reads the
 * tables through the driver instead. NOT in the file: the structure (drizzle/ has it), the
 * search data (the jobs embedding-refresh and rag-ingest rebuild it) and the documents in R2.
 *
 * File, before gzip and encryption: a line about the backup, then two lines per table: name and
 * row count, and the rows as one JSON array.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import type { NeonQueryFunction } from "@neondatabase/serverless";

type Sql = NeonQueryFunction<false, false>;

/** Where the files go: a bucket, or a Map in a test. */
export type Store = {
  put(name: string, body: Buffer): Promise<void>;
  get(name: string): Promise<Buffer>;
  list(prefix: string): Promise<{ name: string; at: Date }[]>;
  remove(name: string): Promise<void>;
};

export type BackupFile = {
  takenAt: string;
  /** `data` stays text: reading numbers in JavaScript can change them. */
  tables: { table: string; rows: number; data: string }[];
};

export const PREFIX = "db/";
/** docs/privacy/backup-erasure-policy.md: a small number of weeks. */
const KEEP_DAYS = 30;
/** Search data, rebuilt from the texts. */
const SKIP = ["ai_embeddings"];
/** Neon answers at most 64 MB per call, and text is larger than what it takes up on disk. */
const BYTES_PER_CALL = 10_000_000;

/* ----- encryption: AES-256-GCM, so a changed file does not open --------------- */

const MAGIC = Buffer.from("CSB1");

function keyBytes(key: string | undefined): Buffer {
  const bytes = Buffer.from(key ?? "", "base64");
  if (bytes.length !== 32) throw new Error("BACKUP_ENCRYPTION_KEY ontbreekt of is geen 32 bytes in base64");
  return bytes;
}

export function seal(text: string, key: string | undefined): { file: Buffer; checksum: string } {
  const packed = gzipSync(text);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), iv);
  const body = Buffer.concat([cipher.update(packed), cipher.final()]);
  return { file: Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]), checksum: sha256(packed) };
}

export function open(file: Buffer, key: string | undefined): BackupFile {
  if (!file.subarray(0, 4).equals(MAGIC)) throw new Error("Dit is geen backupbestand van Chef & Serve");
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(key), file.subarray(4, 16));
  decipher.setAuthTag(file.subarray(16, 32));
  let packed: Buffer;
  try {
    packed = Buffer.concat([decipher.update(file.subarray(32)), decipher.final()]);
  } catch {
    throw new Error("De backup gaat niet open: verkeerde sleutel of beschadigd bestand");
  }
  const [head, ...lines] = gunzipSync(packed).toString("utf8").split("\n");
  const tables: BackupFile["tables"] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) tables.push({ ...JSON.parse(lines[i]!), data: lines[i + 1]! });
  return { ...JSON.parse(head!), tables };
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/* ----- reading ----------------------------------------------------------------- */

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** All rows of all tables, as the text of the file. */
async function dump(sql: Sql, takenAt: string): Promise<string> {
  const tables = (await sql`
    SELECT c.relname AS name, pg_table_size(c.oid)::float8 AS size,
           coalesce(array_agg(a.attname::text) FILTER (WHERE t.typname = 'vector'), '{}') AS vectors
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    JOIN pg_type t ON t.oid = a.atttypid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> ALL(${SKIP})
    GROUP BY c.oid, c.relname
    ORDER BY c.relname
  `) as { name: string; size: number; vectors: string[] }[];
  if (tables.length === 0) throw new Error("De database heeft geen tabellen");

  const calls: (typeof tables)[] = [[]];
  let size = 0;
  for (const table of tables) {
    if (size > 0 && size + table.size > BYTES_PER_CALL) {
      calls.push([]);
      size = 0;
    }
    calls.at(-1)!.push(table);
    size += table.size;
  }

  const lines = [JSON.stringify({ format: 1, takenAt, skipped: SKIP })];
  for (const call of calls) {
    // One moment in time per call. A small database fits in one call.
    const answers = await sql.transaction(
      call.map(({ name, vectors }) =>
        // Without its hash the embedding-refresh job makes a dropped vector again.
        sql(
          `SELECT count(*)::int AS rows, coalesce(jsonb_agg(to_jsonb(t) - $1::text[]), '[]')::text AS data FROM ${quoted(name)} t`,
          [vectors.length > 0 ? [...vectors, "embedded_text_hash"] : []],
        ),
      ),
      { readOnly: true, isolationLevel: "RepeatableRead" },
    );
    call.forEach(({ name }, i) => {
      const { rows, data } = answers[i]![0] as { rows: number; data: string };
      lines.push(JSON.stringify({ table: name, rows }), data);
    });
  }
  return lines.join("\n");
}

/* ----- the job -------------------------------------------------------------------- */

export type Result = { name: string; size: number; tables: number; rows: number; removed: number };

/** Throws when anything is not right. Either way there is a row in backup_runs. */
export async function makeBackup(args: { sql: Sql; store: Store; key: string | undefined; now?: Date }): Promise<Result> {
  const { sql, store, key, now = new Date() } = args;
  const [run] = await sql`INSERT INTO backup_runs (status, error) VALUES ('failed', 'niet afgemaakt') RETURNING id`;
  try {
    keyBytes(key);
    const { file, checksum } = seal(await dump(sql, now.toISOString()), key);
    const name = `${PREFIX}${now.toISOString().slice(0, 19).replaceAll(":", "")}Z.backup`;
    await store.put(name, file);

    // A backup nobody can read is not a backup: fetch it, open it, count the rows.
    const stored = await store.get(name);
    if (sha256(stored) !== sha256(file)) throw new Error("Het bestand in de opslag is anders dan wat we stuurden");
    const { tables } = open(stored, key);
    const wrong = tables.find((t) => (JSON.parse(t.data) as unknown[]).length !== t.rows);
    if (wrong) throw new Error(`Tabel ${wrong.table} is niet compleet`);

    const limit = now.getTime() - KEEP_DAYS * 86_400_000;
    const old = (await store.list(PREFIX)).filter((f) => f.at.getTime() < limit);
    for (const f of old) await store.remove(f.name);

    await sql`
      UPDATE backup_runs SET status = 'ok', error = NULL, finished_at = now(), file_size = ${file.length},
        checksum = ${checksum}, encrypted_checksum = ${sha256(file)}, location = ${name}
      WHERE id = ${run!.id}`;
    return { name, size: file.length, tables: tables.length, rows: tables.reduce((n, t) => n + t.rows, 0), removed: old.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await sql`UPDATE backup_runs SET error = ${message.slice(0, 500)}, finished_at = now() WHERE id = ${run!.id}`;
    throw err;
  }
}
