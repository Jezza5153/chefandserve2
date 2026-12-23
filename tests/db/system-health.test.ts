/** The health page, the system dashboard and the alarm: what they say when something works or not. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq, sql } from "drizzle-orm";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import HealthPage from "@/app/(admin)/admin/system/health/page";
import SystemDashboardPage from "@/app/(admin)/admin/system/page";
import { GET as healthCheck } from "@/app/api/cron/health-check/route";
import { db } from "@/lib/db/client";
import {
  backupRuns,
  businessSettings,
  emailMessages,
  integrationOutbox,
  notificationRoutes,
  notifications,
  webhooksReceived,
} from "@/lib/db/schema";
import { env } from "@/lib/env";
import { getIntegrationHealth, invalidateHealthCache } from "@/lib/integrations/health";
import { getSystemHealth, interval } from "@/lib/integrations/health-report";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";

useDatabase();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let resendKey: () => Response;
onFetch((url) => (url === "https://api.resend.com/domains" ? Promise.resolve(resendKey()) : undefined));
beforeEach(() => {
  invalidateCache();
  resendKey = () => Response.json({ name: "restricted_api_key" }, { status: 401 });
});
afterEach(() => {
  for (const name of ["HEALTH_ALERTS_ENABLED", "WEB_PUSH_ENABLED", "RESEND_INBOUND_SECRET"]) delete process.env[name];
});

const part = async (key: string) => (await getSystemHealth()).find((p) => p.key === key)!;
async function job(name: string, state: Record<string, string>) {
  const value = { label: `Taak ${name}`, schedule: "0 7 * * *", since: ago(48 * HOUR), ...state };
  await db
    .insert(businessSettings)
    .values({ key: `job:${name}`, value })
    .onConflictDoUpdate({ target: businessSettings.key, set: { value } });
}
const ranWell = (ms: number) => ({ status: "ok", lastRunAt: ago(ms), lastOkAt: ago(ms) });
/** A worker that is alive, so only the thing under test is wrong. */
const workerRuns = () => job("deliver-outbox", { schedule: "*/5 * * * *", ...ranWell(MINUTE) });

async function read(page: Promise<ReactElement>): Promise<string> {
  return renderToStaticMarkup(await page)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

test("time between two runs", () => {
  assert.equal(interval("*/2 * * * *"), 2 * MINUTE);
  assert.equal(interval("7,22,37,52 * * * *"), 15 * MINUTE);
  assert.equal(interval("0 * * * *"), HOUR);
  assert.equal(interval("0 */6 * * *"), 6 * HOUR);
  assert.equal(interval("30 6 * * *"), 24 * HOUR);
  assert.equal(interval("0 9 * * 4"), 7 * 24 * HOUR);
});

test("a job: works, too late, broken, never ran, not switched on", async () => {
  await job("good", ranWell(23 * HOUR));
  await job("late", ranWell(27 * HOUR));
  await job("broken", { status: "failed", reason: "geen tegoed", lastRunAt: ago(HOUR), lastOkAt: ago(25 * HOUR) });
  await job("new", { since: ago(HOUR) });
  await job("missed", { since: ago(30 * HOUR) });
  await job("off", { status: "skipped", reason: "X_ENABLED staat niet aan", lastRunAt: ago(HOUR) });

  const seen = Object.fromEntries((await getSystemHealth()).map((p) => [p.key, p]));
  assert.deepEqual(
    ["good", "late", "broken", "new", "missed", "off"].map((n) => [seen[`job:${n}`]!.state, seen[`job:${n}`]!.alarm]),
    [["ok", false], ["late", true], ["broken", true], ["never", false], ["never", true], ["off", false]],
  );
  assert.match(seen["job:broken"]!.detail, /geen tegoed/);
  assert.ok(seen["job:broken"]!.lastOkAt);
  assert.match(seen["job:off"]!.detail, /X_ENABLED/);
  assert.equal(seen["job:off"]!.lastOkAt, null);
});

test("a job that runs every few minutes may stumble once", async () => {
  await job("often", { schedule: "*/2 * * * *", status: "failed", reason: "x", lastRunAt: ago(0), lastOkAt: ago(4 * MINUTE) });
  assert.deepEqual([(await part("job:often")).state, (await part("job:often")).alarm], ["broken", false]);
  await job("often", { schedule: "*/2 * * * *", status: "failed", reason: "x", lastRunAt: ago(0), lastOkAt: ago(HOUR) });
  assert.equal((await part("job:often")).alarm, true);
});

test("the backup: not switched on, never made, fresh, old and failed", async () => {
  assert.equal((await part("backup")).state, "off");
  await job("backup", { status: "skipped", reason: "BACKUP_ENABLED staat niet aan", lastRunAt: ago(HOUR) });
  assert.match((await part("backup")).detail, /BACKUP_ENABLED/);
  await job("backup", {});
  assert.deepEqual([(await part("backup")).state, (await part("backup")).alarm], ["never", true]);

  await job("backup", ranWell(HOUR));
  await db.insert(backupRuns).values({ status: "ok", startedAt: new Date(ago(HOUR)), finishedAt: new Date(ago(HOUR)) });
  assert.equal((await part("backup")).state, "ok");
  await db.update(backupRuns).set({ startedAt: new Date(ago(30 * HOUR)), finishedAt: new Date(ago(30 * HOUR)) });
  assert.equal((await part("backup")).state, "late");
  await db.insert(backupRuns).values({ status: "failed", error: "niet afgemaakt" });
  assert.equal((await part("backup")).state, "late", "one that is busy has not failed");
  await db.insert(backupRuns).values({ status: "failed", error: "x", finishedAt: new Date() });
  assert.equal((await part("backup")).state, "broken");

  invalidateHealthCache();
  const age = Date.now() - (await getIntegrationHealth()).lastBackupAt!.getTime();
  assert.equal(Math.round(age / HOUR), 30, "the integrations page shows the last good one");
});

test("sending mail: a key Resend refuses is broken, a key that may only send is fine", async () => {
  await db.insert(emailMessages).values({ providerMessageId: "a", toEmail: "a@test.invalid", template: "x", eventKey: "x", status: "sent" });
  assert.equal((await part("mail-out")).state, "ok");
  resendKey = () => Response.json({ name: "rate_limit_exceeded" }, { status: 429 });
  assert.equal((await part("mail-out")).state, "ok", "busy is not broken");
  for (const [name, status] of [["validation_error", 401], ["restricted_api_key", 403], ["suspended_api_key", 403]] as const) {
    resendKey = () => Response.json({ name }, { status });
    assert.equal((await part("mail-out")).state, "broken", name);
  }
  resendKey = () => {
    throw new Error("weg");
  };
  assert.equal((await part("mail-out")).state, "broken");
});

test("sending mail: the live site says so when no mail reaches people", async (t) => {
  const { NODE_ENV } = process.env;
  const site = (values: Record<string, string>) => Object.assign(process.env, { VERCEL_ENV: "production", NODE_ENV: "production", ...values });
  t.after(() => {
    for (const name of ["VERCEL_ENV", "NODE_ENV", "APP_ENV", "MAIL_REDIRECT_TO"]) delete process.env[name];
    if (NODE_ENV !== undefined) Object.assign(process.env, { NODE_ENV });
  });
  await db.insert(emailMessages).values({ providerMessageId: "a", toEmail: "a@test.invalid", template: "x", eventKey: "x", status: "sent" });

  site({ APP_ENV: "Productie" });
  const wrong = await part("mail-out");
  assert.deepEqual([wrong.state, wrong.alarm], ["broken", true]);
  assert.match(wrong.detail, /Alle mail wordt tegengehouden/);
  assert.match(wrong.todo!, /APP_ENV dan op production/);
  site({ MAIL_REDIRECT_TO: "tester@office.example" });
  assert.match((await part("mail-out")).detail, /naar de testmailbox/);

  site({ APP_ENV: "staging" });
  assert.deepEqual([(await part("mail-out")).state, (await part("mail-out")).alarm], ["off", false]);
  site({ APP_ENV: "production" });
  assert.equal((await part("mail-out")).state, "ok");
});

test("one missed answer is not an outage", async (t) => {
  await db.insert(emailMessages).values({ providerMessageId: "a", toEmail: "a@test.invalid", template: "x", eventKey: "x", status: "sent" });
  const missed = new Set<string>();
  t.after(
    onFetch((url, init) => {
      const who = new Headers(init?.headers).has("Neon-Connection-String") ? "database" : new URL(url).host;
      if (missed.has(who)) return undefined;
      missed.add(who);
      return Promise.reject(new Error("socket hang up"));
    }),
  );
  assert.equal((await part("database")).state, "ok");
  missed.delete("api.resend.com");
  assert.equal((await part("mail-out")).state, "ok");
});

test("receiving mail: without a key it is off, and a refused signature is broken", async () => {
  assert.equal((await part("mail-in")).state, "off");
  process.env.RESEND_INBOUND_SECRET = "x";
  assert.equal((await part("mail-in")).state, "never");
  await db.insert(webhooksReceived).values({ source: "resend_inbound", payload: {}, signatureValid: true, createdAt: new Date(ago(HOUR)) });
  assert.equal((await part("mail-in")).state, "ok");
  await db.insert(webhooksReceived).values({ source: "resend_inbound", payload: {}, signatureValid: false });
  assert.equal((await part("mail-in")).state, "broken");
});

test("push: off, never used, works, waiting too long and refused", async () => {
  assert.equal((await part("push")).state, "off");
  process.env.WEB_PUSH_ENABLED = "true";
  assert.equal((await part("push")).state, "never");
  const row = (idempotencyKey: string, extra: object) =>
    db.insert(integrationOutbox).values({
      provider: "web_push", eventType: "x", entityType: "x", entityId: "x", payloadJson: {}, idempotencyKey, ...extra,
    });
  await row("a", { status: "sent", sentAt: new Date(ago(HOUR)), createdAt: new Date(ago(HOUR)) });
  assert.equal((await part("push")).state, "ok");
  await row("b", { nextAttemptAt: new Date(ago(HOUR)) });
  assert.equal((await part("push")).state, "late");
  await row("c", { status: "failed" });
  assert.equal((await part("push")).state, "broken");
});

test("the page shows the reason, the last success and what to do", async () => {
  await signIn({ role: "super_admin" });
  await workerRuns();
  await job("broken", { status: "failed", reason: "geen tegoed", lastRunAt: ago(HOUR), lastOkAt: "2026-01-05T11:00:00Z" });
  const text = await read(HealthPage());
  assert.match(text, /Taak broken De laatste keer mislukt: geen tegoed Laatste keer goed: 5 jan 2026,? 12:00 Wat te doen: .*? Stuk/);
  assert.match(text, /1 onderdeel heeft aandacht nodig/);
  assert.match(text, /Reservekopie Er wordt geen reservekopie gemaakt/);
  assert.doesNotMatch(text, /\b(failed|skipped|ok)\b/);
});

test("the dashboard does not call it fine while there is no backup or a job is broken", async () => {
  await signIn({ role: "super_admin" });
  await workerRuns();
  await job("broken", { status: "failed", reason: "x", lastRunAt: ago(HOUR) });
  const text = await read(SystemDashboardPage());
  assert.match(text, /Kritiek/);
  assert.match(text, /Taak broken: stuk/);
  assert.match(text, /Reservekopie: niet ingeschakeld/);
  assert.match(text, /1 van 2 taken lopen/);
});

/* ----- alarm ------------------------------------------------------------------ */

const check = async () => (await healthCheck(cronRequest())).json();
const bells = () => db.select().from(notifications);

test("without the switch there is no alarm", async () => {
  await signIn({ role: "super_admin" });
  await job("broken", { status: "failed", reason: "x", lastRunAt: ago(HOUR) });
  assert.match((await check()).skipped, /HEALTH_ALERTS_ENABLED/);
  assert.equal(mails.length, 0);
  assert.equal((await bells()).length, 0);
});

test("one mail and one bell per problem per day, and one line when it is over", async () => {
  process.env.HEALTH_ALERTS_ENABLED = "true";
  const admin = await signIn({ role: "super_admin" });
  await signIn({ role: "owner", grants: [] });
  await workerRuns();
  await check();
  assert.equal(mails.length, 0, "nothing wrong, nothing sent");

  await job("a", { status: "failed", reason: "geheim detail", lastRunAt: ago(HOUR) });
  await Promise.all([check(), check()]);
  await check();
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0]!.to, [admin.email]);
  assert.match(mails[0]!.subject, /Taak a/);
  assert.match(mails[0]!.html, /admin\/system\/health/);
  assert.doesNotMatch(mails[0]!.html, /geheim detail/);
  assert.deepEqual((await bells()).map((b) => b.userId), [admin.id]);
  assert.equal((await db.select().from(emailMessages)).length, 1);

  await job("b", { status: "failed", reason: "x", lastRunAt: ago(HOUR) });
  await check();
  assert.equal(mails.length, 2);
  assert.doesNotMatch(mails[1]!.subject, /Taak a/);

  await db.update(businessSettings).set({ updatedAt: sql`now() - interval '25 hours'` }).where(eq(businessSettings.key, "health_alert:job:a"));
  await check();
  assert.equal(mails.length, 3, "still broken a day later");

  await job("a", ranWell(0));
  await check();
  await check();
  assert.equal(mails.length, 4);
  assert.match(mails[3]!.subject, /opgelost: Taak a/);

  await job("a", { status: "failed", reason: "x", lastRunAt: ago(HOUR) });
  await check();
  assert.equal(mails.length, 4, "a problem that comes and goes is told once a day");
});

test("a stopped worker is one problem, not one per job", async () => {
  process.env.HEALTH_ALERTS_ENABLED = "true";
  await signIn({ role: "super_admin" });
  for (const name of ["a", "b", "c"]) await job(name, ranWell(40 * HOUR));
  await check();
  assert.equal(mails.length, 1);
  assert.match(mails[0]!.subject, /Achtergronddienst/);
  assert.doesNotMatch(mails[0]!.subject, /Taak/);
});

test("when the mail is refused the bell rings once, and the mail follows as soon as it can", async () => {
  process.env.HEALTH_ALERTS_ENABLED = "true";
  await signIn({ role: "super_admin" });
  await workerRuns();
  await job("a", { status: "failed", reason: "x", lastRunAt: ago(HOUR) });
  mailService.refuse = "quota";
  for (let i = 0; i < 3; i++) assert.equal((await healthCheck(cronRequest())).status, 502);
  assert.deepEqual((await bells()).map((b) => b.title), ["Er is iets stuk: Taak a"]);

  mailService.refuse = undefined;
  await Promise.all([check(), check()]);
  await check();
  assert.equal(mails.length, 1);
  assert.match(mails[0]!.subject, /Taak a/);
  assert.equal((await bells()).length, 1);
});

test("the bell rings when mail itself is what is broken", async () => {
  process.env.HEALTH_ALERTS_ENABLED = "true";
  await signIn({ role: "super_admin" });
  await workerRuns();
  mailService.refuse = "quota";
  resendKey = () => new Response(null, { status: 401 });
  assert.equal((await check()).ok, false);
  assert.match((await bells())[0]!.title, /Mail versturen/);
});

test("switched off on the routes page: no mail, no bell, and the check itself is fine", async () => {
  process.env.HEALTH_ALERTS_ENABLED = "true";
  await signIn({ role: "super_admin" });
  await workerRuns();
  await job("a", { status: "failed", reason: "x", lastRunAt: ago(HOUR) });
  await db.insert(notificationRoutes).values({ event: "error_critical", recipients: [], enabled: false });
  invalidateCache();
  assert.equal((await healthCheck(cronRequest())).status, 200);
  assert.equal(mails.length, 0);
  assert.equal((await bells()).length, 0);
});

test("a database that is away is mailed without the database, once a day", async (t) => {
  process.env.HEALTH_ALERTS_ENABLED = "true";
  const keys: (string | null)[] = [];
  t.after(
    onFetch((url, init) => {
      const headers = new Headers(init?.headers);
      if (headers.has("Neon-Connection-String")) return Promise.reject(new Error("connect ECONNREFUSED"));
      if (url === "https://api.resend.com/emails") keys.push(headers.get("Idempotency-Key"));
      return undefined;
    }),
  );
  await check();
  await check();
  assert.match(mails[0]!.subject, /database/);
  assert.deepEqual(mails[0]!.to, ["admin@test.invalid"]);
  assert.deepEqual(mails[0], mails[1]);
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1], "the mail service drops the second one");

  // A test environment on the same mail account has a key of its own.
  process.env.MAIL_REDIRECT_TO = "tester@office.example";
  t.after(() => delete process.env.MAIL_REDIRECT_TO);
  await check();
  assert.deepEqual(mails[2]!.to, ["tester@office.example"]);
  assert.notEqual(keys[2], keys[0]);
});

test("a database alarm that was held back is not a success", async (t) => {
  process.env.HEALTH_ALERTS_ENABLED = "true";
  t.mock.method(console, "warn", () => {});
  const settings = env as { JEZZA_EMAIL: string };
  const { JEZZA_EMAIL } = settings;
  settings.JEZZA_EMAIL = "admin@office.example";
  t.after(() => (settings.JEZZA_EMAIL = JEZZA_EMAIL));
  t.after(
    onFetch((_url, init) =>
      new Headers(init?.headers).has("Neon-Connection-String") ? Promise.reject(new Error("connect ECONNREFUSED")) : undefined,
    ),
  );
  assert.equal((await healthCheck(cronRequest())).status, 502);
  assert.equal(mails.length, 0);
});
