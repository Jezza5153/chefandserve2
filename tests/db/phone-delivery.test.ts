/** Messages to the phone: they arrive once, or end with a reason. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { GET } from "@/app/api/cron/deliver-push/route";
import { db } from "@/lib/db/client";
import { chefs, integrationOutbox, pushSubscriptions } from "@/lib/db/schema";
import { subscribePush } from "@/lib/domain/push-subscriptions";
import { notifyUser } from "@/lib/integrations/notifications";
import { retryRow } from "@/lib/integrations/outbox";
import { setPref } from "@/lib/integrations/prefs";
import { internationalNumber } from "@/lib/integrations/whatsapp";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser } from "../_support/factories";
import { onFetch } from "../_support/preload";

useDatabase();

/** What the push service and sent.dm got, and what they answer. */
let calls: { url: string; init: RequestInit }[] = [];
let answer: (url: string) => Response;
onFetch((url, init) => {
  if (!/push\.test\.invalid|api\.sent\.dm/.test(url)) return undefined;
  calls.push({ url, init: init! });
  return Promise.resolve().then(() => answer(url));
});

beforeEach(() => {
  calls = [];
  answer = (url) =>
    url.includes("sent.dm") ? Response.json({ success: true, data: {} }) : new Response(null, { status: 201 });
  process.env.WEB_PUSH_ENABLED = "true";
  process.env.CHEF_WHATSAPP_ENABLED = "true";
});
afterEach(() => {
  delete process.env.WEB_PUSH_ENABLED;
  delete process.env.CHEF_WHATSAPP_ENABLED;
});

async function chefWithPhone(endpoint = "a") {
  const user = await makeUser({ kind: "chef" });
  await makeChef({ userId: user.id, phone: "06 - 00 00 00 00" });
  await addPhone(user.id, endpoint);
  return user;
}

async function addPhone(userId: string, endpoint: string) {
  const browser = createECDH("prime256v1");
  browser.generateKeys();
  await subscribePush({
    userId,
    endpoint: `https://push.test.invalid/${endpoint}`,
    p256dh: browser.getPublicKey("base64url"),
    auth: randomBytes(16).toString("base64url"),
  });
}

const push = (userId: string) =>
  notifyUser({ userId, type: "shift_proposed", title: "Nieuwe dienst", push: true });
const whatsapp = (userId: string) =>
  notifyUser({
    userId,
    type: "shift_proposed",
    title: "Nieuwe dienst",
    whatsapp: { template: "chef_nieuwe_dienst", params: { voornaam: "A", klant: "B", datum: "C" } },
  });

const run = async () => (await GET(cronRequest())).json();
const rows = () => db.select().from(integrationOutbox).orderBy(integrationOutbox.createdAt);
/** Let time pass for every waiting message. */
const wait = (minutes: number) =>
  db.update(integrationOutbox).set({
    nextAttemptAt: sql`${integrationOutbox.nextAttemptAt} - make_interval(mins => ${minutes}::int)`,
  });

test("a push message reaches the phone, encrypted and signed", async () => {
  const chef = await chefWithPhone();
  await push(chef.id);
  await run();
  assert.equal(calls.length, 1);
  const headers = new Headers(calls[0]!.init.headers);
  assert.match(headers.get("authorization")!, /^vapid t=/);
  assert.equal(headers.get("content-encoding"), "aes128gcm");
  assert.ok((calls[0]!.init.body as Uint8Array).length > 0);
  const [row] = await rows();
  assert.equal(row!.status, "sent");
  assert.ok(row!.sentAt);
});

test("a WhatsApp message goes to the number in international form", async () => {
  const chef = await chefWithPhone();
  await whatsapp(chef.id);
  await run();
  const body = JSON.parse(String(calls[0]!.init.body));
  assert.deepEqual(body.to, ["+31600000000"]);
  assert.equal(body.template.name, "chef_nieuwe_dienst");
  assert.equal((await rows())[0]!.status, "sent");
});

test("phone numbers as people type them", () => {
  for (const typed of ["06-00000000", "0031 600000000", "+31 (0)6 0000 0000", "31600000000", "+31 06 0000 0000", "6 0000 0000"]) {
    assert.equal(internationalNumber(typed), "+31600000000");
  }
  assert.equal(internationalNumber("+32 470 00 00 00"), "+32470000000");
  assert.equal(internationalNumber("geen"), null);
  assert.equal(internationalNumber("0612"), null);
});

test("two workers at the same moment send a message once", async () => {
  const chef = await chefWithPhone();
  await push(chef.id);
  await whatsapp(chef.id);
  await Promise.all([run(), run()]);
  await run();
  assert.equal(calls.length, 2);
});

test("a message that breaks does not hold up the others", async () => {
  const chef = await chefWithPhone();
  await db.insert(integrationOutbox).values({
    provider: "web_push",
    eventType: "notify.push",
    entityType: "notification",
    entityId: "x",
    payloadJson: "geen bericht",
    idempotencyKey: "broken",
  });
  await db.insert(pushSubscriptions).values({
    userId: chef.id,
    endpoint: "https://push.test.invalid/bad-key",
    p256dh: "x",
    auth: "x",
  });
  await push(chef.id);
  await whatsapp(chef.id);
  await run();
  assert.equal(calls.length, 2);
  const status = Object.fromEntries((await rows()).map((r) => [r.idempotencyKey.split(":")[0], r.status]));
  assert.equal(status["notify.push"], "sent");
  assert.equal(status["notify.whatsapp"], "sent");
  assert.notEqual(status["broken"], "sent");
});

test("a refused message is tried six times with a growing wait, and then ends with the reason", async () => {
  const chef = await chefWithPhone();
  await push(chef.id);
  answer = () => new Response(null, { status: 503 });
  for (const minutes of [1, 5, 15, 30, 60]) {
    await run();
    const tried = calls.length;
    await wait(minutes - 0.5 > 1 ? minutes - 1 : 0);
    await run();
    assert.equal(calls.length, tried, `not again within ${minutes} minutes`);
    await wait(minutes);
  }
  await run();
  await wait(600);
  await run();
  assert.equal(calls.length, 6);
  const [row] = await rows();
  assert.equal(row!.status, "failed");
  assert.match(row!.lastError!, /503/);

  answer = () => new Response(null, { status: 201 });
  await retryRow(row!.id);
  await run();
  assert.equal((await rows())[0]!.status, "sent");
});

test("a second attempt carries the same key, so sent.dm does not deliver it twice", async () => {
  const chef = await chefWithPhone();
  await whatsapp(chef.id);
  answer = () => {
    throw new Error("socket hang up");
  };
  await run();
  answer = () => Response.json({ success: true, data: {} });
  await wait(2);
  await run();
  const keys = calls.map((c) => new Headers(c.init.headers).get("Idempotency-Key"));
  assert.deepEqual(keys, [(await rows())[0]!.id, (await rows())[0]!.id]);
  assert.equal((await rows())[0]!.status, "sent");
});

test("a push goes to an https address only, and not on to another one", async () => {
  const chef = await chefWithPhone();
  await push(chef.id);
  answer = () => new Response(null, { status: 307, headers: { location: "https://push.test.invalid/other" } });
  await run();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.init.redirect, "manual");
  assert.match((await rows())[0]!.lastError!, /307/);

  await db.update(pushSubscriptions).set({ endpoint: "http://push.test.invalid/a" });
  await wait(2);
  await run();
  assert.equal(calls.length, 1);
});

test("a chef who does not want a kind of message does not get it", async () => {
  const chef = await chefWithPhone();
  await setPref({ userId: chef.id, eventKey: "push:shift_proposed", enabled: false });
  await setPref({ userId: chef.id, eventKey: "whatsapp:shift_proposed", enabled: false });
  await push(chef.id);
  await whatsapp(chef.id);
  await run();
  assert.equal(calls.length, 0);
  for (const row of await rows()) assert.deepEqual([row.status, row.lastError], ["skipped", "De ontvanger wil dit bericht niet."]);
});

test("a phone that dropped its address is removed, and the other phone still gets the message", async () => {
  const chef = await chefWithPhone("old");
  await addPhone(chef.id, "new");
  await push(chef.id);
  answer = (url) => new Response(null, { status: url.endsWith("old") ? 410 : 201 });
  await run();
  const left = await db.select().from(pushSubscriptions);
  assert.deepEqual(left.map((p) => p.endpoint), ["https://push.test.invalid/new"]);
  assert.equal((await rows())[0]!.status, "sent");
});

test("a chef without a phone or number does not count as reached", async () => {
  const user = await makeUser({ kind: "chef" });
  await makeChef({ userId: user.id });
  await push(user.id);
  await whatsapp(user.id);
  await run();
  assert.equal(calls.length, 0);
  for (const row of await rows()) {
    assert.equal(row.status, "skipped");
    assert.match(row.lastError!, /geen/);
  }
});

test("the owner's WhatsApp switch per chef is respected", async () => {
  const user = await chefWithPhone();
  await db.update(chefs).set({ whatsappEnabled: false }).where(eq(chefs.userId, user.id));
  await whatsapp(user.id);
  await run();
  assert.equal(calls.length, 0);
});

test("a message whose worker died is picked up again after ten minutes", async () => {
  const chef = await chefWithPhone();
  await push(chef.id);
  await db.update(integrationOutbox).set({
    status: "processing",
    attempts: 1,
    nextAttemptAt: sql`now() + interval '10 minutes'`,
  });
  await run();
  assert.equal(calls.length, 0);
  await wait(11);
  await run();
  assert.equal((await rows())[0]!.status, "sent");
});

test("a message of hours ago is not sent any more, whatever state it was left in", async () => {
  const chef = await chefWithPhone();
  await push(chef.id);
  await push(chef.id);
  const [first] = await rows();
  await db.update(integrationOutbox).set({ status: "processing" }).where(eq(integrationOutbox.id, first!.id));
  await wait(180);
  await run();
  assert.equal(calls.length, 0);
  for (const row of await rows()) {
    assert.equal(row.status, "skipped");
    assert.match(row.lastError!, /te laat/);
  }
});

test("a channel that is off ends its messages, says so, and leaves the other channel alone", async () => {
  delete process.env.WEB_PUSH_ENABLED;
  const chef = await chefWithPhone();
  await push(chef.id);
  await whatsapp(chef.id);
  assert.equal((await run()).skipped, undefined);
  assert.equal(calls.length, 1);
  const [pushRow] = await rows();
  assert.equal(pushRow!.status, "skipped");
  assert.match(pushRow!.lastError!, /WEB_PUSH_ENABLED/);

  delete process.env.CHEF_WHATSAPP_ENABLED;
  assert.match((await run()).skipped, /WEB_PUSH_ENABLED.*CHEF_WHATSAPP_ENABLED/);
});
