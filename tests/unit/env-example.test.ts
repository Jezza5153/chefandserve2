/** The example settings file: complete, and a copy of it with the required values filled in works. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const load = createRequire(__filename);
const envFile = join(process.cwd(), "src/lib/env.ts");
const lines = readFileSync(join(process.cwd(), ".env.example"), "utf8").split("\n");
const settings = (line: RegExp) => lines.flatMap((l) => (line.exec(l) ? [[RegExp.$1, RegExp.$2] as const] : []));
const example = Object.fromEntries(settings(/^([A-Z][A-Z0-9_]*)=(.*)$/));

/** Start the app with only these settings. Gives back what it asked for, and what the log says. */
function start(t: TestContext, given: Record<string, string>) {
  const real = process.env;
  const asked = new Set<string>();
  const warn = t.mock.method(console, "warn", () => {});
  delete load.cache[envFile];
  process.env = new Proxy({ ...given } as unknown as NodeJS.ProcessEnv, {
    get(target, name) {
      if (typeof name === "string" && /^[A-Z]/.test(name)) asked.add(name);
      return target[name as string];
    },
  });
  try {
    load(envFile);
    return { asked, log: warn.mock.calls.map((c) => String(c.arguments[0])).join("\n") };
  } finally {
    process.env = real;
    warn.mock.restore();
    delete load.cache[envFile];
  }
}

const required = ["AUTH_SECRET", "DATABASE_URL", "DATABASE_URL_UNPOOLED", "RESEND_API_KEY", "RESEND_FROM_EMAIL", "JEZZA_EMAIL", "MAARTEN_EMAIL", "GINA_EMAIL"];

test("a copy with only the required values starts, without a remark, and with everything else off", (t) => {
  const filled = { ...example, ...Object.fromEntries(required.map((name) => [name, process.env[name]!])) };
  assert.equal(start(t, filled).log, "");
  for (const name of required) assert.equal(example[name], "", `${name} has no value in the example`);
  assert.deepEqual(Object.keys(example).filter((name) => example[name] === "true"), ["RETENTION_DRY_RUN"]);
});

test("every setting the app asks for stands in the example once", (t) => {
  const named = settings(/^(?:# )?([A-Z][A-Z0-9_]*)=(.*)$/).map(([name]) => name);
  assert.equal(new Set(named).size, named.length);
  const { asked } = start(t, process.env as Record<string, string>);
  assert.ok(asked.size > 60);
  // Vercel and Node give these by themselves.
  for (const name of asked) if (/^(VERCEL|NODE)_/.test(name)) asked.delete(name);
  assert.deepEqual([...asked].filter((name) => !named.includes(name)), []);
});
