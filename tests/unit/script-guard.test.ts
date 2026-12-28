/** Scripts only touch a database that is on the list, and every script asks before it opens one. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { judge } from "../../scripts/lib/databases.mjs";

const at = (host: string, direct = host) => ({
  DATABASE_URL: `postgresql://u:secret@${host}/db`,
  DATABASE_URL_UNPOOLED: `postgresql://u:secret@${direct}/db`,
});
const TEST_DB = "ep-green-mouse-a1b2.eu.aws.neon.tech";
const PROD = "ep-icy-scene-a1b2.eu.aws.neon.tech";

test("a test database is fine, pooled or not, and so is one on this computer", () => {
  assert.equal(judge(at("ep-green-mouse-a1b2-pooler.eu.aws.neon.tech", TEST_DB)).refuse, undefined);
  assert.equal(judge(at("localhost:5432")).refuse, undefined);
});

test("production, an unknown address, a missing one and two different ones are refused", () => {
  assert.ok(judge(at(PROD)).refuse);
  assert.ok(judge(at("ep-green-mousetrap-a1.eu.aws.neon.tech")).refuse);
  assert.ok(judge(at("example.com/ep-green-mouse")).refuse);
  assert.ok(judge({ DATABASE_URL: at(TEST_DB).DATABASE_URL }).refuse);
  assert.ok(judge(at(TEST_DB, PROD)).refuse);
});

test("a maintenance script reaches production only through its own start command", () => {
  const options = { mayBeProduction: true };
  assert.ok(judge(at(PROD), options).refuse);
  assert.equal(judge({ ...at(PROD), ALLOW_PRODUCTION_SCRIPT: "1" }, options).refuse, undefined);
  assert.ok(judge({ ...at(PROD), ALLOW_PRODUCTION_SCRIPT: "1" }).refuse, "a test script never does");
  assert.ok(judge({ ...at("ep-other.neon.tech"), ALLOW_PRODUCTION_SCRIPT: "1" }, options).refuse);
});

test("a refusal never shows the password", () => {
  for (const env of [at(PROD), at(TEST_DB, PROD), at("not a host")]) assert.doesNotMatch(judge(env).refuse!, /secret/);
});

const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts", "/index.tsx"];
function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? path.join("src", spec.slice(2))
    : spec.startsWith(".")
      ? path.join(path.dirname(from), spec)
      : null;
  if (!base) return null;
  return EXTENSIONS.map((e) => base + e).find((p) => existsSync(p) && statSync(p).isFile()) ?? null;
}
const withoutComments = (file: string) =>
  readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*(\/\/|#!).*$/gm, "");

/** Follows the imports of a file until one of them opens a database. */
function opensDatabase(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const code = withoutComments(file);
  if (/@neondatabase\/serverless|process\.env\.DATABASE_URL/.test(code)) return true;
  for (const [, lead, spec] of code.matchAll(
    /(import\s+type\s[^;]*?from\s*|from\s*|import\s*\(\s*|import\s+|require\(\s*)["']([^"']+)["']/g,
  )) {
    if (lead!.startsWith("import type")) continue;
    const next = resolve(file, spec!);
    if (next && opensDatabase(next, seen)) return true;
  }
  return false;
}

test("every script that opens a database has the guard as its first statement", () => {
  const files = [
    ...readdirSync("scripts").map((f) => `scripts/${f}`),
    ...readdirSync("src/lib/db").filter((f) => f.startsWith("seed")).map((f) => `src/lib/db/${f}`),
  ].filter((f) => /\.(ts|mts|mjs|js)$/.test(f));
  const opening = files.filter((f) => opensDatabase(f));
  assert.ok(opening.length > 100, `found only ${opening.length}, so the search itself is broken`);
  const without = opening.filter((f) => !/^\s*import "[./]+(scripts\/)?lib\/(test|ops)-db\.mjs";/.test(withoutComments(f)));
  assert.deepEqual(without, []);
});
