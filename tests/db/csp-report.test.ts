/** What a browser reports about our pages: kept when it is a report, and nothing else. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { POST } from "@/app/api/csp-report/route";
import { db } from "@/lib/db/client";
import { errorLog } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";

useDatabase();

const legacy = (fields: object = {}) => ({
  "csp-report": {
    "document-uri": "https://app.test.invalid/recover/password?token=geheim#x",
    "violated-directive": "img-src 'self' data:",
    "blocked-uri": "https://cdn.test.invalid/a.png?wie=ik",
    disposition: "report",
    ...fields,
  },
});
const modern = (body: object = {}) => [{
  type: "csp-violation",
  body: { documentURL: "https://app.test.invalid/chef", effectiveDirective: "script-src-elem", blockedURL: "inline", disposition: "report", ...body },
}];

/** Send it the way a browser does. The rows that are there afterwards. */
async function sent(body: unknown, init: RequestInit = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const answer = await POST(new Request("https://app.test.invalid/api/csp-report", { method: "POST", body: text, ...init }));
  assert.equal(answer.status, 204);
  assert.equal(await answer.text(), "");
  return db.select().from(errorLog);
}

test("a report of an older browser is kept, with addresses without their query", async () => {
  const [row] = await sent(legacy());
  assert.equal(row!.message, "CSP report: img-src blocked https://cdn.test.invalid/a.png");
  assert.equal(row!.url, "https://app.test.invalid/recover/password");
  assert.equal(row!.severity, "info");
  assert.deepEqual(row!.context, {
    csp: true, violatedDirective: "img-src", blockedUri: "https://cdn.test.invalid/a.png", disposition: "report",
  });
});

test("a report of a newer browser is kept too", async () => {
  const [row] = await sent(modern());
  assert.equal(row!.message, "CSP report: script-src-elem blocked inline");
  assert.equal(row!.url, "https://app.test.invalid/chef");
});

for (const [what, body] of [
  ["a rule that does not exist", legacy({ "violated-directive": "Bel meteen 06-1" })],
  ["words instead of an address", legacy({ "blocked-uri": "Uw account is gestopt" })],
  ["an address that runs code", legacy({ "blocked-uri": "javascript:alert(1)" })],
  ["something that is no text", legacy({ "blocked-uri": { a: 1 } })],
  ["a list instead of an address", legacy({ "blocked-uri": ["https://cdn.test.invalid/a.png"] })],
  ["a list instead of a rule", legacy({ "violated-directive": ["img-src"] })],
  ["an object instead of a report", { "csp-report": { body: legacy()["csp-report"] } }],
  ["no rule at all", legacy({ "violated-directive": undefined })],
  ["another kind of report", [{ type: "deprecation", body: { message: "x" } }]],
  ["an empty list", []],
  ["nothing", ""],
  ["null", "null"],
  ["no JSON", "{"],
  ["a report that is much too long", legacy({ extra: "x".repeat(40_000) })],
  ["a report of 5 MB", legacy({ "blocked-uri": `https://cdn.test.invalid/${"a".repeat(5_000_000)}` })],
  ["lists in lists in lists", "[".repeat(8000) + "]".repeat(8000)],
] as const) {
  test(`not kept, and nobody is told: ${what}`, async () => {
    assert.deepEqual(await sent(body), []);
  });
}

test("a long address is cut off, and other fields are not kept", async () => {
  const [row] = await sent(legacy({ "blocked-uri": `https://cdn.test.invalid/${"a".repeat(3000)}`, "script-sample": "geheim", disposition: "anders" }));
  assert.ok(row!.message.length < 400);
  assert.doesNotMatch(JSON.stringify(row), /geheim|anders/);
});

test("a login or a code in an address is not kept, and an odd page address costs only that", async () => {
  await sent(legacy({
    "document-uri": "https://jan:geheim@app.test.invalid/api/auth/callback/resend?token=geheim&email=jan#geheim",
    "blocked-uri": "https://jan:geheim@cdn.test.invalid/a.png#geheim",
  }));
  const rows = await sent(legacy({ "document-uri": { wie: ["geheim"] }, disposition: ["geheim"] }));
  assert.equal(rows.length, 2);
  assert.doesNotMatch(JSON.stringify(rows), /geheim|jan/);
  assert.deepEqual(rows.map((r) => r.url).sort(), ["https://app.test.invalid/api/auth/callback/resend", null]);
});

test("an upload to our storage is reported without the name of the file", async (t) => {
  Object.assign(env, { R2_ENDPOINT: "https://account.storage.test.invalid" });
  t.after(() => void Object.assign(env, { R2_ENDPOINT: undefined }));
  for (const host of ["account.storage.test.invalid", "files.account.storage.test.invalid"]) {
    const rows = await sent(legacy({ "violated-directive": "connect-src", "blocked-uri": `https://${host}/chefs/1/2/paspoort-jan.pdf?X-Amz-Signature=geheim` }));
    assert.equal(rows.at(-1)!.message, `CSP report: connect-src blocked https://${host}`);
    assert.doesNotMatch(JSON.stringify(rows), /paspoort|geheim/);
    await db.delete(errorLog);
  }
});

test("a body that keeps coming is not read to the end", async () => {
  let pieces = 0;
  const body = new ReadableStream({
    pull(stream) {
      if (++pieces > 1000) return stream.close();
      stream.enqueue(new TextEncoder().encode("x".repeat(1024)));
    },
  });
  assert.deepEqual(await sent("", { body, duplex: "half" } as RequestInit), []);
  assert.ok(pieces < 50, `${pieces} pieces`);
});

test("one sender can keep us busy for a while, not for ever, and is not in the way of another one", async () => {
  const from = (ip: string) => ({ headers: { "x-forwarded-for": ip } });
  let rows = await sent(legacy(), from("192.0.2.1"));
  while (rows.length < 60) rows = await sent(legacy(), from("192.0.2.1"));
  assert.equal((await sent(legacy(), from("192.0.2.1"))).length, 60);
  assert.equal((await sent(legacy(), from("192.0.2.2"))).length, 61);
});
