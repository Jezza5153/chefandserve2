/** Mail from the workers: to whom, how it ends, and what happens when it cannot leave. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { db } from "@/lib/db/client";
import { auditLog, businessSettings, errorLog, roles, userRoles } from "@/lib/db/schema";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeClient, makeShift, makeUser } from "../_support/factories";
import { mails, mailService, stubModule } from "../_support/preload";
import { makeWorkedJob, textOf } from "./_hours";

useDatabase();
stubModule("dotenv", { config: () => ({}) });

const load = createRequire(join(process.cwd(), "workers/_"));
/** Run a worker the way Railway does, and give back its exit code and what it printed as an error. */
async function start(t: TestContext, name: string): Promise<{ code: number; errors: string }> {
  const errors = t.mock.method(console, "error", () => {});
  const exit = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  delete load.cache[load.resolve(`./${name}`)];
  load(`./${name}`);
  const code = await exit;
  // The real exit does not come back. This one does, so let the worker reach its end.
  await new Promise((resolve) => setImmediate(resolve));
  return { code, errors: errors.mock.calls.map((call) => String(call.arguments[0])).join("\n") };
}

async function withRole(key: string, ...emails: string[]) {
  const [role] = await db.insert(roles).values({ key, label: key }).returning();
  for (const [i, email] of emails.entries()) {
    const user = await makeUser({ status: "active", email, createdAt: new Date(Date.UTC(2026, 0, 1 + i)) });
    await db.insert(userRoles).values({ userId: user.id, roleId: role!.id });
  }
}
const OWNERS = ["a@test.invalid", "b@test.invalid"];

test("the weekly mail goes to every owner and ends with how to reach the office", async (t) => {
  await withRole("owner", ...OWNERS);
  await withRole("super_admin", "beheer@test.invalid");
  assert.equal((await start(t, "weekly-digest")).code, 0);
  assert.deepEqual(mails.map((m) => m.to), [OWNERS]);
  assert.ok(textOf(mails[0]!.html).endsWith(`Bel kantoor: ${site.phoneDisplay} , of mail ${site.email} .`));
  assert.equal(mails[0]!.reply_to, site.email);
});

test("a shift just after midnight has the Dutch date in the weekly mail", async (t) => {
  await withRole("owner", ...OWNERS);
  const startsAt = new Date(Date.now() + 2 * 24 * 3600_000);
  startsAt.setUTCHours(23, 30, 0, 0);
  await makeShift({ clientId: (await makeClient()).id, startsAt });
  await start(t, "weekly-digest");
  const nextDay = new Date(startsAt.getTime() + 3600_000);
  const date = nextDay.toLocaleDateString("nl-NL", { weekday: "short", day: "numeric", month: "short" });
  assert.ok(textOf(mails[0]!.html).includes(`${date} — `), textOf(mails[0]!.html));
});

test("the daily error mail goes to the super admins", async (t) => {
  await withRole("owner", ...OWNERS);
  await withRole("super_admin", "beheer@test.invalid", "beheer2@test.invalid");
  await db.insert(errorLog).values({ message: "x" });
  assert.equal((await start(t, "error-digest")).code, 0);
  assert.deepEqual(mails.map((m) => m.to), [["beheer@test.invalid", "beheer2@test.invalid"]]);
});

test("the mail about hours to pay out goes to every owner; refused, the job has failed", async (t) => {
  await withRole("owner", ...OWNERS);
  await makeWorkedJob();
  assert.equal((await start(t, "payingit-sync")).code, 0);
  assert.deepEqual(mails.map((m) => m.to), [OWNERS]);
  mailService.refuse = "daily limit";
  assert.equal((await start(t, "payingit-sync")).code, 1);
});

test("hours a client leaves for ten days: one mail to the office, tried again until it left", async (t) => {
  await withRole("owner", ...OWNERS);
  await db.insert(businessSettings).values({ key: "hours_reminders", value: { enabled: true } });
  await makeWorkedJob({ status: "submitted", submittedAt: new Date(Date.now() - 11 * 24 * 3600_000) });

  mailService.refuse = "daily limit";
  await start(t, "hours-reminders");
  assert.equal(await db.$count(auditLog), 0, "a mail that did not leave is not written down as sent");

  mailService.refuse = undefined;
  for (let i = 0; i < 2; i++) assert.equal((await start(t, "hours-reminders")).code, 0);
  assert.deepEqual(mails.map((m) => m.to), [OWNERS]);
  assert.match(mails[0]!.subject, /11 dagen niet getekend/);
});

test("Railway without APP_ENV: no mail, and the job fails with what to do", async (t) => {
  await withRole("owner", "owner@office.example");
  t.mock.method(console, "warn", () => {});
  const { code, errors } = await start(t, "weekly-digest");
  assert.equal(code, 1);
  assert.equal(mails.length, 0);
  assert.match(errors, /MailError: .*APP_ENV=production op Railway/);
});

test("a test environment with a test mailbox: the mail goes there", async (t) => {
  await withRole("owner", "owner@office.example");
  process.env.MAIL_REDIRECT_TO = "tester@office.example";
  t.after(() => delete process.env.MAIL_REDIRECT_TO);
  assert.equal((await start(t, "weekly-digest")).code, 0);
  assert.deepEqual(mails.map((m) => m.to), [["tester@office.example"]]);
  assert.match(mails[0]!.subject, /^\[TEST voor owner@office\.example\]/);
});
