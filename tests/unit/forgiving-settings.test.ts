/** Settings the site can do without: a wrong value is named in the log and never stops the site. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { mailIsLive } from "@/lib/mailer";

const load = createRequire(__filename);
const file = join(process.cwd(), "src/lib/env.ts");

/** Start the app with these settings: what the code reads, and what the log says. */
function start(t: TestContext, settings: Record<string, string>) {
  const warn = t.mock.method(console, "warn", () => {});
  Object.assign(process.env, settings);
  delete load.cache[file];
  try {
    const { env } = load(file) as typeof import("@/lib/env");
    return { env, log: warn.mock.calls.map((c) => String(c.arguments[0])).join("\n") };
  } finally {
    for (const name of Object.keys(settings)) delete process.env[name];
    warn.mock.restore();
  }
}

const wrong: Record<string, string> = {
  APP_ENV: "prod",
  MAIL_REDIRECT_TO: "tester",
  NEXT_PUBLIC_MAARTEN_PHONE: "+31612345678",
  HEALTH_ALERTS_ENABLED: "ja",
  SHIFT_REMINDERS_SEND: "1",
  INVOICE_REMINDERS_ENABLED: "aan",
  INVOICE_REMINDERS_SEND: "yes",
  OFFER_EXPIRY_SWEEP_SEND: "TRUE",
};

for (const [name, value] of Object.entries(wrong)) {
  test(`${name}=${value}: the site starts, the log names the setting, and it counts as not set`, (t) => {
    const { env, log } = start(t, { [name]: value });
    assert.match(log, new RegExp(name));
    assert.equal(env[name as keyof typeof env], undefined);
  });
}

test("right and empty values give no message", (t) => {
  assert.equal(start(t, Object.fromEntries(Object.keys(wrong).map((name) => [name, ""]))).log, "");
  const { env, log } = start(t, {
    APP_ENV: "staging",
    MAIL_REDIRECT_TO: "tester@office.example",
    NEXT_PUBLIC_MAARTEN_PHONE: "020-555 01 23",
    HEALTH_ALERTS_ENABLED: "true",
    SHIFT_REMINDERS_SEND: "true",
    INVOICE_REMINDERS_SEND: "false",
  });
  assert.equal(log, "");
  assert.deepEqual([env.APP_ENV, env.HEALTH_ALERTS_ENABLED, env.INVOICE_REMINDERS_SEND], ["staging", "true", "false"]);
});

test("a capital or a line end from a dashboard is no reason for a message: the mailer reads it too", (t) => {
  const { env, log } = start(t, { APP_ENV: "Production\n", MAIL_REDIRECT_TO: " tester@office.example " });
  assert.equal(log, "");
  assert.deepEqual([env.APP_ENV, env.MAIL_REDIRECT_TO], ["production", "tester@office.example"]);
  assert.equal(mailIsLive({ APP_ENV: "Production\n" }), true);
});

test("a setting the site cannot do without still stops the start", (t) => {
  const secret = process.env.AUTH_SECRET!;
  try {
    assert.throws(() => start(t, { AUTH_SECRET: "short" }), /AUTH_SECRET/);
  } finally {
    process.env.AUTH_SECRET = secret;
  }
});
