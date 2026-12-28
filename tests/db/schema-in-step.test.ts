/** schema.ts, the newest snapshot of the generator and the migrated database tell the same story. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";

import { db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";

import { useDatabase } from "../_support/db";

useDatabase();

const tables = `(select oid, relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r')`;
/** Everything Postgres itself says about a table, one line per column, index and rule. */
const FACTS = `
  select t.relname as table, 'column ' || a.attname as name,
    concat_ws(' ', format_type(a.atttypid, a.atttypmod), case when a.attnotnull then 'not null' end,
      'default ' || pg_get_expr(d.adbin, d.adrelid)) as fact
  from ${tables} t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
  union all
  select t.relname, 'index ' || i.indexrelid::regclass, pg_get_indexdef(i.indexrelid)
  from ${tables} t join pg_index i on i.indrelid = t.oid
  union all
  select t.relname, 'rule ' || c.conname, pg_get_constraintdef(c.oid) || case when c.convalidated then '' else ' not checked' end
  from ${tables} t join pg_constraint c on c.conrelid = t.oid
  order by 1, 2`;

type Fact = { table: string; name: string; fact: string };
const asLines = (rows: Fact[]) => rows.map((r) => `${r.table} | ${r.name} | ${r.fact}`);

test("the generator finds nothing to do after the newest migration", async () => {
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
    entries: { idx: number; when: number; tag: string }[];
  };
  const [before, newest] = journal.entries.slice(-2);
  const snapshot = (tag: string) => JSON.parse(readFileSync(`drizzle/meta/${tag.slice(0, 4)}_snapshot.json`, "utf8"));
  assert.ok(newest!.when > before!.when, "a migration with an older time is skipped on a server");
  assert.equal(snapshot(newest!.tag).prevId, snapshot(before!.tag).id);
  const now = generateDrizzleJson(schema as never, snapshot(newest!.tag).id);
  assert.deepEqual(await generateMigration(snapshot(newest!.tag), now as never), []);
});

test("the migrated database has the columns, defaults, indexes and links of schema.ts", async () => {
  const empty = generateDrizzleJson({});
  const wanted = await PGlite.create();
  try {
    for (const statement of await generateMigration(empty, generateDrizzleJson(schema as never))) await wanted.exec(statement);
    const asWritten = asLines((await wanted.query<Fact>(FACTS)).rows);
    const migrated = asLines((await db.execute(sql.raw(FACTS))).rows as Fact[]);
    assert.ok(asWritten.length > 1000);
    assert.deepEqual(asWritten.filter((l) => !migrated.includes(l)), [], "in schema.ts, not in the database");
    assert.deepEqual(migrated.filter((l) => !asWritten.includes(l)), [], "in the database, not in schema.ts");
  } finally {
    await wanted.close();
  }
});
