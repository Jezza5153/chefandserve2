/** The addresses of the old form: closed for everybody, unless the key is set and the delivery has it. */
import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";

import WebhookPage from "@/app/(admin)/admin/system/webhooks/[id]/page";
import WebhooksPage from "@/app/(admin)/admin/system/webhooks/page";
import * as chefRoute from "@/app/api/intake/chef/route";
import * as clientRoute from "@/app/api/intake/client/route";
import { db } from "@/lib/db/client";
import { chefSubmissions, clientSubmissions, errorLog, rateLimits, webhooksReceived } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();
const KEY = "test-old-form-key-0123456789";
const settings = env as Record<string, unknown>;
afterEach(() => void (settings.JOTFORM_WEBHOOK_SECRET = undefined));

const FORM = { submissionID: "1", formID: "2", q3_naam: "Sam Kok", q4_email: "sam@test.invalid" };
const deliver = async (route: { POST: (r: Request) => Promise<Response> }, query = "", body: unknown = FORM) => {
  const answer = await route.POST(
    new Request(`https://app.test.invalid/api/intake/x${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return [answer.status, await answer.json()] as const;
};
const kept = async () =>
  [await db.$count(webhooksReceived), await db.$count(chefSubmissions), await db.$count(clientSubmissions), mails.length];

test("without a key both addresses are closed, keep nothing and do not say why", async () => {
  for (const route of [chefRoute, clientRoute]) {
    for (const query of ["", "?key=", `?key=${KEY}`]) assert.deepEqual(await deliver(route, query), [410, { ok: false }]);
    const visit = route.GET();
    assert.deepEqual([visit.status, await visit.text()], [404, ""]);
  }
  assert.deepEqual(await kept(), [0, 0, 0, 0]);
});

test("with a key only a delivery that has it comes in, and the answer holds nothing else", async () => {
  settings.JOTFORM_WEBHOOK_SECRET = KEY;
  for (const query of ["", "?key=", "?key=wrong", `?key=${KEY}x`, `?sleutel=${KEY}`]) {
    assert.deepEqual(await deliver(chefRoute, query), [401, { ok: false }], query);
  }
  assert.deepEqual(await kept(), [0, 0, 0, 0]);

  assert.deepEqual(await deliver(chefRoute, `?key=${KEY}`), [200, { ok: true }]);
  assert.deepEqual(await deliver(clientRoute, `?key=${KEY}`), [200, { ok: true }]);
  assert.deepEqual(await kept(), [2, 1, 1, 2]);
  assert.doesNotMatch(JSON.stringify(await db.select().from(webhooksReceived)), new RegExp(KEY));
});

test("a delivery that cannot be read says only that it failed", async (t: TestContext) => {
  t.mock.method(console, "error", () => {});
  settings.JOTFORM_WEBHOOK_SECRET = KEY;
  assert.deepEqual(await deliver(chefRoute, `?key=${KEY}`, { q3_naam: "Sam" }), [400, { ok: false }]);
});

test("however many deliveries are refused, the log gets one line a Dutch day, without what was in them", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-03-01T10:00:00Z") });
  const refused = async () => {
    await db.delete(rateLimits); // the limit per hour is not what this is about
    await Promise.all([deliver(chefRoute), deliver(clientRoute), deliver(chefRoute, "?key=x")]);
  };
  for (let i = 0; i < 3; i++) await refused();
  // 23:30 UTC on the first is the second of March here.
  t.mock.timers.setTime(new Date("2027-03-01T23:30:00Z").getTime());
  await refused();
  const lines = await db.select().from(errorLog);
  assert.deepEqual(lines.map((l) => [l.message, l.severity]), Array(2).fill(["Er komt nog post binnen van het oude formulier.", "warning"]));
  assert.doesNotMatch(JSON.stringify(lines), /Sam|sam@|key=/);
});

test("the limit per address comes before the key", async () => {
  settings.JOTFORM_WEBHOOK_SECRET = KEY;
  let status = 0;
  for (let i = 0; i < 200 && status !== 429; i++) [status] = await deliver(chefRoute, "?key=x");
  assert.deepEqual(await deliver(chefRoute, `?key=${KEY}`), [429, { ok: false }]);
  assert.deepEqual(await kept(), [0, 0, 0, 0]);
});

test("the administrator can process a stored delivery again while the addresses are closed", async () => {
  await signIn({ role: "super_admin" });
  const [stored] = await db
    .insert(webhooksReceived)
    .values({ source: "jotform", payload: { kind: "chef", body: FORM } })
    .returning();
  const page = await WebhookPage({ params: Promise.resolve({ id: stored!.id }) });
  assert.match(words(await show(page)), /het oude formulier · chef/);
  assert.equal(await redirectOf(actionOf(page, { button: "Replay" })(new FormData())), "/admin/system/webhooks");
  assert.equal(await db.$count(chefSubmissions), 1);
});

test("the test buttons are there only with the key, which stays on the server", async () => {
  await signIn({ role: "super_admin" });
  const closed = await WebhooksPage();
  assert.doesNotMatch(await show(closed), /Oud formulier testen|jotform/i);

  settings.JOTFORM_WEBHOOK_SECRET = KEY;
  const open = await WebhooksPage();
  const html = await show(open);
  assert.match(html, /Oud formulier testen/);
  assert.doesNotMatch(html, new RegExp(KEY));
  const send = actionOf(open, { prop: "send" }) as unknown as () => Promise<{ ok: boolean }>;
  assert.deepEqual(await send(), { ok: true });
  assert.equal(await db.$count(chefSubmissions), 1);

  // A button on a page that was still open.
  settings.JOTFORM_WEBHOOK_SECRET = undefined;
  assert.deepEqual(await send(), { ok: false });
  assert.equal(await db.$count(chefSubmissions), 1);
});
