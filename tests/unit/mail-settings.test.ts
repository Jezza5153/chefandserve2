/** The start-up check: what the builder hears about the mail settings before a mail goes wrong. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import * as site from "@/lib/site";

import { stubModule } from "../_support/preload";

let phone: string | null = site.officePhone();
stubModule("@/lib/site", { ...site, officePhone: () => phone });

const load = createRequire(__filename);
const file = join(process.cwd(), "src/lib/env.ts");

/** Start the app with these settings. Answers with the warnings on the console. */
function start(t: TestContext, settings: Record<string, string> = {}): string {
  const warn = t.mock.method(console, "warn", () => {});
  Object.assign(process.env, settings);
  delete load.cache[file];
  try {
    load(file);
  } finally {
    for (const name of Object.keys(settings)) delete process.env[name];
    warn.mock.restore();
  }
  return warn.mock.calls.map((call) => String(call.arguments[0])).join("\n");
}

test("no number of the office: the app starts and says that mails leave without one", (t) => {
  assert.equal(start(t), "");
  phone = null;
  assert.match(start(t), /No phone number of the office.*NEXT_PUBLIC_MAARTEN_PHONE/);
  phone = site.officePhone();
});

test("a wrong mail setting is named at the start, a right or empty one is not", (t) => {
  assert.match(start(t, { APP_ENV: "prod" }), /APP_ENV: .*all mail is held back/);
  assert.match(start(t, { MAIL_REDIRECT_TO: "tester" }), /MAIL_REDIRECT_TO/);
  assert.equal(start(t, { APP_ENV: "", MAIL_REDIRECT_TO: "" }), "");
  assert.equal(start(t, { APP_ENV: "staging", MAIL_REDIRECT_TO: "tester@office.example" }), "");
});
