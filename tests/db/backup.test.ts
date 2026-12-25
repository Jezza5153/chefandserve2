/** The nightly backup and putting it back. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, test } from "node:test";

import { desc, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, backupRuns, chefs, shiftHours } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";

import { restore } from "../../scripts/lib/restore";
import { makeBackup, open, type Store } from "../../workers/_backup";
import { sql as workerSql } from "../../workers/_lib";
import { backupStore } from "../../workers/_r2";

import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makeJob } from "../_support/factories";

useDatabase();

const key = randomBytes(32).toString("base64");
let files: Map<string, { body: Buffer; at: Date }>;
let store: Store;
beforeEach(() => {
  files = new Map();
  store = {
    put: async (name, body) => void files.set(name, { body, at: new Date() }),
    get: async (name) => files.get(name)!.body,
    list: async (prefix) => [...files].filter(([n]) => n.startsWith(prefix)).map(([name, f]) => ({ name, at: f.at })),
    remove: async (name) => void files.delete(name),
  };
});

const run = (extra: object = {}) => makeBackup({ sql: workerSql, store, key, ...extra });
const lastRun = async () => (await db.select().from(backupRuns).orderBy(desc(backupRuns.startedAt)).limit(1))[0]!;
const putBack = (backup: ReturnType<typeof open>, execute = true) => withTx((tx) => restore(tx, backup, { execute }));

/** Every row of every table, as the database writes it. */
async function everything(): Promise<Record<string, string>> {
  const { rows: tables } = await db.execute(sql`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`);
  const all: Record<string, string> = {};
  for (const { t } of tables as { t: string }[]) {
    const { rows } = await db.execute(sql`SELECT coalesce(string_agg(x::text, E'\n' ORDER BY x::text), '') AS d FROM ${sql.identifier(t)} x`);
    all[t] = (rows[0] as { d: string }).d;
  }
  return all;
}

async function someData() {
  const job = await makeJob();
  await makeHours({ placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id });
  await db.update(chefs).set({ languages: ["nl", 'en "UK"'], notes: "regel 1\nregel 2 \\ 'x' €" });
  await db.insert(auditLog).values({ action: "x", resource: "x", after: { n: 12345678901234.56, leeg: null, lijst: [1] } });
}

test("a backup put back gives the same database, and the relations are checked again", async () => {
  await someData();
  const before = await everything();
  const result = await run();
  assert.ok(result.rows > 5);
  const file = open(files.get(result.name)!.body, key);

  await makeChef({ fullName: "Na de backup" });
  await db.delete(shiftHours);
  const report = await putBack(file);
  assert.deepEqual([report.written, report.broken], [true, []]);

  const after = await everything();
  // The backup was busy writing its own line at that moment.
  delete before.backup_runs;
  delete after.backup_runs;
  assert.deepEqual(after, before);
  await assert.rejects(db.update(shiftHours).set({ chefId: randomUUID() }), /foreign key/);
});

test("without --execute nothing changes", async () => {
  await someData();
  const { name } = await run();
  await makeChef();
  const before = await everything();
  const report = await putBack(open(files.get(name)!.body, key), false);
  assert.equal(report.written, false);
  assert.deepEqual(report.tables.find((t) => t.table === "chefs"), { table: "chefs", inBackup: 1, inDatabase: 2 });
  assert.deepEqual(await everything(), before);
});

test("a database without the right columns is refused before anything is touched", async () => {
  await someData();
  const { name } = await run();
  const file = open(files.get(name)!.body, key);
  file.tables.find((t) => t.table === "chefs")!.data = '[{"id":"x","nieuwe_kolom":1}]';
  const before = await everything();
  await assert.rejects(putBack(file), /chefs\.nieuwe_kolom.*migraties/);
  assert.deepEqual(await everything(), before);
});

test("rows that point to nothing are named", async () => {
  await someData();
  const { name } = await run();
  const file = open(files.get(name)!.body, key);
  Object.assign(file.tables.find((t) => t.table === "chefs")!, { rows: 0, data: "[]" });
  assert.match((await putBack(file)).broken.join(), /placements/);
});

test("the stored file is unreadable without the key and does not open when it was changed", async () => {
  await makeChef({ fullName: "Geheime Naam" });
  const { name } = await run();
  const { body } = files.get(name)!;
  assert.equal(body.includes("Geheime Naam"), false);
  assert.throws(() => open(body, randomBytes(32).toString("base64")), /verkeerde sleutel/);
  const changed = Buffer.from(body);
  changed[changed.length - 1]! ^= 1;
  assert.throws(() => open(changed, key), /beschadigd/);
});

test("no key or a short key: no file, and the reason is on record", async () => {
  for (const bad of [undefined, "", "a29ydA=="]) {
    await assert.rejects(run({ key: bad }), /BACKUP_ENCRYPTION_KEY/);
    assert.equal(files.size, 0);
    const row = await lastRun();
    assert.equal(row.status, "failed");
    assert.match(row.error!, /BACKUP_ENCRYPTION_KEY/);
  }
});

test("a good run is recorded; files older than thirty days go, but only after a good run", async () => {
  const old = (days: number) => ({ body: Buffer.from("x"), at: new Date(Date.now() - days * 86_400_000) });
  files.set("db/oud.backup", old(31));
  files.set("db/jong.backup", old(29));
  files.set("iets-anders", old(400));

  await assert.rejects(run({ store: { ...store, get: async () => Buffer.from("anders") } }), /anders dan wat we stuurden/);
  assert.ok(files.has("db/oud.backup"));
  assert.equal((await lastRun()).status, "failed");

  const { name, removed } = await run();
  assert.equal(removed, 1);
  assert.ok(files.has("db/jong.backup") && files.has("iets-anders") && files.has(name));
  const row = await lastRun();
  assert.deepEqual([row.status, row.location, row.fileSize, row.error], ["ok", name, files.get(name)!.body.length, null]);
  assert.ok(row.finishedAt && row.checksum && row.encryptedChecksum);
});

test("backups never go to the bucket of the documents", () => {
  const settings = {
    BACKUP_R2_BUCKET: "a", BACKUP_R2_ACCESS_KEY_ID: "x", BACKUP_R2_SECRET_ACCESS_KEY: "x",
    R2_BUCKET: "a", R2_ENDPOINT: "https://r2.test.invalid",
  };
  Object.assign(process.env, settings);
  assert.throws(() => backupStore(), /dezelfde bucket/);
  process.env.R2_BUCKET = "b";
  assert.ok(backupStore());
  for (const name of Object.keys(settings)) delete process.env[name];
  assert.throws(() => backupStore(), /ontbreekt/);
});

test("the restore script stops before it touches a database that is not on the list", () => {
  const start = (host: string) => {
    const address = `postgresql://u:secret@${host}/db`;
    const env = { ...process.env, DATABASE_URL: address, DATABASE_URL_UNPOOLED: address };
    return spawnSync("npx", ["tsx", "scripts/restore-backup.ts", "--execute", "--file=package.json"], { encoding: "utf8", env });
  };
  const refused = start("ep-other-1a2b.neon.test.invalid");
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /ep-other-1a2b is not a test database/);
  // On the list: it goes on, and stops at the file.
  const allowed = start("localhost");
  assert.equal(allowed.status, 1);
  assert.match(allowed.stderr, /geen backupbestand/);
});

test("search data stays out, together with the mark that it is up to date", async (t) => {
  t.after(() => db.execute(sql`ALTER TABLE chefs DROP COLUMN embedding, DROP COLUMN IF EXISTS embedded_text_hash`));
  await db.execute(sql`CREATE DOMAIN vector AS text`);
  await db.execute(sql`ALTER TABLE chefs ADD COLUMN embedding vector, ADD COLUMN IF NOT EXISTS embedded_text_hash text`);
  await makeChef({ fullName: "A" });
  await db.execute(sql`UPDATE chefs SET embedding = '[1,2]', embedded_text_hash = 'h'`);
  const [row] = JSON.parse(open(files.get((await run()).name)!.body, key).tables.find((x) => x.table === "chefs")!.data);
  assert.equal(row.full_name, "A");
  assert.equal("embedding" in row || "embedded_text_hash" in row, false);
});
