/**
 * A real Postgres inside the test process (PGlite), built from the project's own migrations.
 *
 * `db` from `@/lib/db/client` works unchanged: the Neon driver talks HTTP, and `./preload`
 * hands those calls to this database. `withTx` opens a WebSocket instead, so `./preload` replaces
 * it with a PGlite transaction. Calling `db` inside it fails here, because on the real server
 * that statement would run outside the transaction.
 *
 * One connection only. Two requests "at the same moment" take turns per statement, and a
 * transaction keeps the floor until it ends: enough to test an atomic UPDATE, not row locks.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach } from "node:test";

import { PGlite, protocol } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

import * as schema from "@/lib/db/schema";

import { cookieJar, login, mails, mailService, onFetch, revalidated, transaction } from "./preload";

const MIGRATIONS = join(process.cwd(), "drizzle");
const CACHE = join(process.cwd(), "node_modules/.cache/test-db");

let pg: PGlite | undefined;

function migrationFiles(): string[] {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  return journal.entries.map((e) => `${e.tag}.sql`);
}

/** Tables made by hand on the servers, outside the migration journal. */
function manualFiles(): string[] {
  return readdirSync(MIGRATIONS).filter((f) => f === "manual_legacy_ops_monthly.sql");
}

/** The empty, migrated database. Built once, then loaded from a file named after its content. */
async function open(): Promise<PGlite> {
  const files = [...migrationFiles(), ...manualFiles()];
  const hash = createHash("sha256");
  for (const f of files) hash.update(readFileSync(join(MIGRATIONS, f)));
  const cached = join(CACHE, `${hash.digest("hex").slice(0, 16)}.tar`);
  if (existsSync(cached)) {
    return PGlite.create({ loadDataDir: new Blob([new Uint8Array(readFileSync(cached))]) });
  }
  const fresh = await PGlite.create();
  for (const f of files) {
    for (const statement of readFileSync(join(MIGRATIONS, f), "utf8").split("--> statement-breakpoint")) {
      if (!statement.trim()) continue;
      try {
        await fresh.exec(statement);
      } catch (e) {
        throw new Error(`Migration ${f} failed: ${(e as Error).message}\n${statement.slice(0, 400)}`);
      }
    }
  }
  const dump = await fresh.dumpDataDir("none");
  mkdirSync(CACHE, { recursive: true });
  // Write and rename, so a second test process never reads half a file.
  const partial = `${cached}.${process.pid}`;
  writeFileSync(partial, new Uint8Array(await dump.arrayBuffer()));
  renameSync(partial, cached);
  return fresh;
}

let last: Promise<unknown> = Promise.resolve();
const insideTransaction = new AsyncLocalStorage<true>();

/** Without this, statements that run side by side can get each other's answer. */
function takeTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = last.then(work);
  last = mine.catch(() => undefined);
  return mine;
}

type Query = { query: string; params: (string | null)[] };

/** Run one statement and answer in the format of Neon's HTTP endpoint: every value as text. */
async function run({ query, params }: Query) {
  const { serialize } = protocol;
  const parts = [
    serialize.parse({ text: query }),
    serialize.bind({ values: params }),
    serialize.describe({ type: "P" }),
    serialize.execute({}),
    serialize.sync(),
  ];
  const { messages } = await pg!.execProtocol(Buffer.concat(parts));
  const fields: { name: string; dataTypeID: number }[] = [];
  const rows: (string | null)[][] = [];
  let command = "";
  for (const m of messages as { name: string; fields?: unknown[]; text?: string }[]) {
    if (m.name === "rowDescription") fields.push(...(m.fields as typeof fields));
    if (m.name === "dataRow") rows.push(m.fields as (string | null)[]);
    if (m.name === "commandComplete") command = m.text ?? "";
  }
  const count = Number(command.split(" ").at(-1));
  return { command: command.split(" ")[0], rowCount: Number.isNaN(count) ? null : count, fields, rows };
}

async function answer(init?: RequestInit): Promise<Response> {
  if (insideTransaction.getStore()) {
    return Response.json({ message: "`db` was used inside withTx: use the handle of the transaction" }, { status: 400 });
  }
  const mine = takeTurn(() => answerNow(init));
  return meter ? meter.together(tablesIn(init), mine) : mine;
}

/* ----- how long a page waits -------------------------------------------------- */

let meter: { together: <T>(tables: string[], answer: Promise<T>) => Promise<T> } | null = null;

/**
 * What a piece of work asks of the database. On the server every query is a request of its own, so what
 * counts is the number of rounds: how often it waits for an answer before it asks the next thing. Queries
 * that run side by side are one round. A round lists the tables that were asked.
 */
export async function measured<T>(work: () => Promise<T>): Promise<{ value: T; rounds: string[][] }> {
  const rounds: string[][] = [];
  let now: { answers: Promise<unknown>[]; tables: string[]; open: Promise<void> } | null = null;
  meter = {
    async together(tables, answer) {
      if (!now) {
        const answers: Promise<unknown>[] = [];
        now = { answers, tables: [], open: quietMoment(() => answers.length) };
        rounds.push(now.tables);
      }
      const round = now;
      round.answers.push(answer);
      round.tables.push(...tables);
      await round.open;
      await Promise.allSettled(round.answers);
      if (now === round) now = null;
      return answer;
    },
  };
  try {
    return { value: await work(), rounds };
  } finally {
    meter = null;
  }
}

/** The first table of every statement in this request. */
function tablesIn(init?: RequestInit): string[] {
  const body = JSON.parse(String(init?.body)) as Query | { queries: Query[] };
  return ("queries" in body ? body.queries : [body]).map(
    ({ query }) => /(?:from|into|update) "?(\w+)/i.exec(query)?.[1] ?? query.slice(0, 40),
  );
}

/** Until nothing was added for a few turns of the event loop: whoever runs side by side has asked by then. */
async function quietMoment(size: () => number): Promise<void> {
  for (let still = 0, last = -1; still < 5; ) {
    await new Promise((next) => setImmediate(next));
    still = size() === last ? still + 1 : 0;
    last = size();
  }
}

async function answerNow(init?: RequestInit): Promise<Response> {
  const body = JSON.parse(String(init?.body)) as Query | { queries: Query[] };
  try {
    if (!("queries" in body)) return Response.json(await run(body));
    const results = [];
    await pg!.exec("BEGIN");
    for (const q of body.queries) results.push(await run(q));
    await pg!.exec("COMMIT");
    return Response.json({ results });
  } catch (e) {
    if ("queries" in body) await pg!.exec("ROLLBACK");
    const { message, code, detail, constraint, table, column } = e as Record<string, string>;
    return Response.json({ message, code, detail, constraint, table, column }, { status: 400 });
  }
}

/**
 * Give every test in this file an empty, migrated database, no login and an empty mailbox.
 * Call it at the top of the file.
 */
export function useDatabase(): void {
  let stop: (() => void) | undefined;
  let tables = "";
  before(async () => {
    pg = await open();
    const { rows } = await pg.query<{ t: string }>(
      `select string_agg(format('%I.%I', schemaname, tablename), ', ') as t from pg_tables where schemaname = 'public'`,
    );
    tables = rows[0]!.t;
    transaction.run = (fn) =>
      takeTurn(() => insideTransaction.run(true, () => drizzle(pg!, { schema }).transaction(fn as never)));
    stop = onFetch((_url, init) =>
      new Headers(init?.headers).has("Neon-Connection-String") ? answer(init) : undefined,
    );
  });
  beforeEach(async () => {
    mails.length = 0;
    revalidated.length = 0;
    mailService.refuse = undefined;
    login.session = null;
    cookieJar.clear();
    await pg!.exec(`truncate ${tables} restart identity cascade`);
  });
  after(async () => {
    stop?.();
    await pg?.close();
    pg = undefined;
  });
}
