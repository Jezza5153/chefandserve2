/** The worker service: what it runs, and what it writes down about it. */
import "./_ops-settings";

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";

import { eq, like, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { businessSettings, errorLog, integrationOutbox, notifications, retentionPolicies } from "@/lib/db/schema";

import { registerJobs, runJob, type Job } from "../../workers/_run";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser } from "../_support/factories";
import { mails, onFetch, stubModule } from "../_support/preload";

useDatabase();
stubModule("dotenv", { config: () => ({}) });
stubModule("node-cron", { schedule: () => ({}) });

let calls: string[] = [];
let answer: () => Response | Promise<Response>;
onFetch((url) => {
  if (!url.startsWith("https://app.test.invalid/")) return undefined;
  calls.push(url);
  return Promise.resolve().then(() => answer());
});
const secret = process.env.CRON_SECRET;
beforeEach(() => {
  calls = [];
  answer = () => Response.json({ ok: true });
  process.env.CRON_SECRET = secret;
});
afterEach(() => {
  delete process.env.TEST_JOB_ENABLED;
  delete process.env.OPENAI_API_KEY;
});

const job = (extra: Partial<Job> = {}): Job =>
  ({ name: "test", schedule: "0 7 * * *", label: "Proeftaak", route: "/api/cron/test", ...extra }) as Job;

async function saved(name = "test") {
  const [row] = await db.select().from(businessSettings).where(eq(businessSettings.key, `job:${name}`));
  return row?.value as Record<string, string | null> | undefined;
}

test("a job that worked is written down with the time", async () => {
  await runJob(job());
  assert.deepEqual(calls, ["https://app.test.invalid/api/cron/test"]);
  const state = await saved();
  assert.deepEqual([state!.status, state!.label, state!.schedule], ["ok", "Proeftaak", "0 7 * * *"]);
  assert.ok(Date.now() - Date.parse(state!.lastOkAt!) < 10_000);
});

for (const [what, reply, reason] of [
  ["an error page", () => new Response("Bad gateway", { status: 502 }), /HTTP 502/],
  ["a refused key", () => new Response("Unauthorized", { status: 401 }), /HTTP 401/],
  ["a route that says it failed", () => Response.json({ ok: false, error: "geen tegoed" }), /geen tegoed/],
  ["a login page", () => new Response("<html>"), /HTTP 200/],
  ["no answer", () => Promise.reject(new Error("connect ETIMEDOUT")), /ETIMEDOUT/],
  ["a job without an owner", () => Response.json({ ok: true, skipped: "owner not found" }), /geen actieve eigenaar/],
] as const) {
  test(`${what} is a failure, and the last success stays known`, async () => {
    await runJob(job());
    const before = (await saved())!.lastOkAt;
    answer = reply;
    assert.equal((await runJob(job())).status, "failed");
    const state = await saved();
    assert.equal(state!.status, "failed");
    assert.match(state!.reason!, reason);
    assert.equal(state!.lastOkAt, before);
  });
}

test("a failure is reported to the error log once, not on every run", async () => {
  answer = () => new Response(null, { status: 500 });
  await runJob(job());
  await runJob(job());
  assert.equal((await db.select().from(errorLog)).length, 1);
  answer = () => Response.json({ ok: true });
  await runJob(job());
  answer = () => new Response(null, { status: 500 });
  await runJob(job());
  assert.equal((await db.select().from(errorLog)).length, 2);
});

test("a job that is switched off does nothing and says why", async () => {
  const withFlag = job({ flag: "TEST_JOB_ENABLED" });
  await runJob(withFlag);
  assert.equal(calls.length, 0);
  let state = await saved();
  assert.equal(state!.status, "skipped");
  assert.match(state!.reason!, /TEST_JOB_ENABLED/);
  assert.equal(state!.lastOkAt, undefined);

  process.env.TEST_JOB_ENABLED = "true";
  answer = () => Response.json({ ok: true, skipped: "disabled" });
  await runJob(withFlag);
  state = await saved();
  assert.equal(state!.status, "skipped");
  assert.match(state!.reason!, /Vercel/);
});

test("a job that is switched on without its key has failed; without a switch the key is the switch", async () => {
  process.env.TEST_JOB_ENABLED = "true";
  assert.equal((await runJob(job({ flag: "TEST_JOB_ENABLED", needs: ["TEST_KEY"] }))).status, "failed");
  assert.equal((await runJob(job({ route: undefined, script: "x", needs: ["TEST_KEY"] } as never))).status, "failed");
  const script = { name: "test", schedule: "0 7 * * *", label: "x", script: "x.ts", needs: ["TEST_KEY"] };
  assert.deepEqual(await runJob(script), { status: "skipped", reason: "TEST_KEY ontbreekt op Railway" });
  delete process.env.CRON_SECRET;
  assert.equal((await runJob(job())).status, "failed");
});

test("the owner's switch decides", async () => {
  const owned = job({ setting: "daily_briefing" });
  assert.equal((await runJob(owned)).status, "skipped");
  await db.insert(businessSettings).values({ key: "daily_briefing", value: { enabled: true } });
  assert.equal((await runJob(owned)).status, "ok");
});

test("'already sent today' is a job well done", async () => {
  answer = () => Response.json({ ok: true, skipped: "already sent today" });
  assert.equal((await runJob(job())).status, "ok");
});

test("a script that stops with an error is a failure, with its own message", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "job-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const write = (name: string, code: string) => {
    writeFileSync(join(dir, name), code);
    return { name: "test", schedule: "0 7 * * *", label: "x", script: join(dir, name) };
  };
  assert.equal((await runJob(write("good.ts", "console.log('done')"))).status, "ok");
  const bad = await runJob(write("bad.ts", "console.log('start'); throw new Error('schijf vol')"));
  assert.equal(bad.status, "failed");
  assert.match((bad as { reason: string }).reason, /schijf vol/);
});

test("the list of jobs is known before the first run, and a job that no longer exists disappears", async () => {
  await registerJobs([job({ name: "a", label: "Oud" }), job({ name: "b" })]);
  await runJob(job({ name: "a" }));
  const { since } = (await saved("a"))!;
  await db.insert(businessSettings).values({ key: "hours_reminders", value: { enabled: true } });
  await registerJobs([job({ name: "a", label: "Nieuw", schedule: "*/5 * * * *" })]);
  const a = await saved("a");
  assert.deepEqual([a!.label, a!.schedule, a!.since, a!.status], ["Nieuw", "*/5 * * * *", since, "ok"]);
  assert.equal(await saved("b"), undefined);
  assert.equal((await db.select().from(businessSettings).where(like(businessSettings.key, "hours%"))).length, 1);
});

/** Run a worker file the way Railway does, and give back its exit code. */
async function start(t: TestContext, file: string): Promise<number> {
  const done = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => {
      resolve(code);
      return new Promise(() => {}); // the real one does not come back
    }) as never);
  });
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve(`./${file}`)];
  load(`./${file}`);
  return done;
}

test("chasing unpaid invoices is a job with a switch: off it does nothing, on it calls the app", async (t) => {
  process.argv.push("--run-now=invoice-reminders");
  t.after(() => {
    process.argv.pop();
    delete process.env.INVOICE_REMINDERS_ENABLED;
  });
  delete process.env.INVOICE_REMINDERS_ENABLED;
  assert.equal(await start(t, "supervisor"), 0);
  const off = await saved("invoice-reminders");
  assert.deepEqual([off!.status, off!.schedule], ["skipped", "0 10 * * 1-5"]);
  assert.match(off!.reason!, /INVOICE_REMINDERS_ENABLED/);
  assert.deepEqual(calls, []);

  t.mock.restoreAll();
  process.env.INVOICE_REMINDERS_ENABLED = "true";
  assert.equal(await start(t, "supervisor"), 0);
  assert.deepEqual(calls, ["https://app.test.invalid/api/cron/invoice-reminders"]);
  assert.equal((await saved("invoice-reminders"))!.status, "ok");
});

test("search data: three refusals in a row end the job as failed", async (t) => {
  // On the servers these come from drizzle/manual_pgvector_prep.sql.
  await db.execute(sql`ALTER TABLE chefs ADD COLUMN IF NOT EXISTS embedded_text_hash text`);
  for (let i = 0; i < 6; i++) await makeChef();
  let asked = 0;
  t.after(
    onFetch((url) => {
      if (!url.includes("api.openai.com")) return undefined;
      asked++;
      return Promise.resolve(Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }));
    }),
  );
  process.env.OPENAI_API_KEY = "test-openai-key";
  assert.equal(await start(t, "embedding-refresh"), 1);
  assert.equal(asked, 3);
});

test("the daily error mail counts every error and leaves browser reports out", async (t) => {
  const row = (severity: "info" | "error" | "critical", n: number) =>
    Array.from({ length: n }, () => ({ message: `soort ${severity}`, severity }));
  await db.insert(errorLog).values([...row("critical", 1), ...row("error", 60), ...row("info", 30)]);
  assert.equal(await start(t, "error-digest"), 0);
  assert.equal(mails.length, 1);
  assert.match(mails[0]!.subject, /61 errors \(61 open\)/);
  assert.match(mails[0]!.html, /soort critical/);
  assert.doesNotMatch(mails[0]!.html, /soort info/);
});

test("outbox rows without a receiver end with a reason; phone messages keep waiting", async (t) => {
  await db.insert(integrationOutbox).values(
    ["internal", "payroll", "csv", "web_push"].map((provider) => ({
      provider,
      eventType: "x",
      entityType: "x",
      entityId: "x",
      payloadJson: {},
      idempotencyKey: provider,
    })),
  );
  assert.equal(await start(t, "deliver-outbox"), 0);
  const rows = Object.fromEntries((await db.select().from(integrationOutbox)).map((r) => [r.provider, r]));
  assert.equal(rows.internal!.status, "sent");
  assert.equal(rows.web_push!.status, "pending");
  for (const provider of ["payroll", "csv"]) {
    assert.equal(rows[provider]!.status, "skipped");
    assert.match(rows[provider]!.lastError!, /geen koppeling/);
  }
});

/** The clean-up is on, and really deletes. */
function cleanUp(t: TestContext, dryRun = "false") {
  process.env.RETENTION_ENABLED = "true";
  process.env.RETENTION_DRY_RUN = dryRun;
  t.after(() => {
    delete process.env.RETENTION_ENABLED;
    delete process.env.RETENTION_DRY_RUN;
  });
}

test("finished messages go after ninety days, waiting ones and recent ones stay", async (t) => {
  const old = new Date(Date.now() - 91 * 24 * 3600_000);
  await db.insert(integrationOutbox).values(
    (["sent", "skipped", "failed", "pending"] as const).flatMap((status) =>
      [old, new Date()].map((createdAt) => ({
        provider: "web_push",
        eventType: "x",
        entityType: "x",
        entityId: "x",
        payloadJson: {},
        idempotencyKey: `${status} ${createdAt === old ? "old" : "new"}`,
        status,
        createdAt,
        sentAt: status === "sent" ? createdAt : null,
      })),
    ),
  );
  await db
    .insert(retentionPolicies)
    .values({ entityType: "integration_outbox", retentionPeriod: "90 days", legalBasis: "x" })
    .onConflictDoNothing();
  cleanUp(t);
  assert.equal(await start(t, "retention"), 0);
  assert.deepEqual(
    (await db.select().from(integrationOutbox)).map((r) => r.idempotencyKey).sort(),
    ["failed new", "pending new", "pending old", "sent new", "skipped new"],
  );
});

test("a notification goes after a year, or after the period in the policy; a dry run only counts", async (t) => {
  const { id: userId } = await makeUser();
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 3600_000);
  await db.insert(notifications).values([
    { userId, type: "x", title: "Vandaag" },
    { userId, type: "x", title: "Vorig seizoen", createdAt: daysAgo(300) },
    { userId, type: "x", title: "Oud", createdAt: daysAgo(367) },
    { userId, type: "x", title: "Oud en gelezen", createdAt: daysAgo(367), readAt: daysAgo(366) },
  ]);
  const left = async () => (await db.select().from(notifications).where(eq(notifications.userId, userId))).map((n) => n.title).sort();
  await db.delete(retentionPolicies);

  cleanUp(t, "true");
  assert.equal(await start(t, "retention"), 0);
  assert.equal((await left()).length, 4);
  cleanUp(t);
  await start(t, "retention");
  assert.deepEqual(await left(), ["Vandaag", "Vorig seizoen"]);
  await db
    .insert(retentionPolicies)
    .values({ entityType: "notifications", retentionPeriod: "200 days", legalBasis: "x" })
    .onConflictDoUpdate({ target: retentionPolicies.entityType, set: { retentionPeriod: "200 days" } });
  await start(t, "retention");
  assert.deepEqual(await left(), ["Vandaag"]);
});
