/** Logging in, staying logged in, and what a wrong password costs. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";

import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import * as OTPAuth from "otpauth";

import {
  checkLoginLimit,
  mayGetLoginMail,
  passwordLogin,
  recheckToken,
  setupComplete,
} from "@/lib/auth-guard";
import { db } from "@/lib/db/client";
import { auditLog, emailMessages, errorLog, rateLimits, users } from "@/lib/db/schema";
import { sendLoginMail } from "@/lib/login-mail";
import { hashPassword } from "@/lib/passwords";
import { takeAttempt } from "@/lib/rate-limit";
import { generateAndPersist } from "@/lib/recovery-codes";
import { encryptSecret, generateSecret } from "@/lib/totp";

import { useDatabase } from "../_support/db";
import { makeUser } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";

useDatabase();
mock.method(console, "error", () => {}); // failures are logged on purpose here

/* ---------- an existing login ---------- */

function tokenOf(user: typeof users.$inferSelect) {
  return {
    userId: user.id,
    email: user.email,
    kind: "internal",
    roles: ["planner"],
    permissionsVersion: user.permissionsVersion,
    totpEnabled: false,
    hasPassword: false,
  };
}

/** The database does not answer while `run` runs. */
async function databaseDown<T>(run: () => Promise<T>): Promise<T> {
  const up = onFetch((_url, init) =>
    new Headers(init?.headers).has("Neon-Connection-String")
      ? Promise.reject(new Error("connection lost"))
      : undefined,
  );
  try {
    return await run();
  } finally {
    up();
  }
}

test("a login survives a database that does not answer, with the same rights as before", async () => {
  const user = await makeUser({ status: "active", passwordHash: "x", totpEnabled: true });
  const token = tokenOf(user);
  assert.deepEqual(await databaseDown(() => recheckToken(token)), token);
  assert.deepEqual(await databaseDown(() => recheckToken(token, true)), token);
});

test("someone who was blocked meanwhile is out as soon as the database answers", async () => {
  const user = await makeUser({ status: "active" });
  await db.update(users).set({ status: "disabled" }).where(eq(users.id, user.id));
  assert.ok(await databaseDown(() => recheckToken(tokenOf(user))));
  assert.equal(await recheckToken(tokenOf(user)), null);
});

test("changed rights or a removed account end the login", async () => {
  const user = await makeUser({ status: "active", permissionsVersion: 2 });
  assert.equal(await recheckToken({ ...tokenOf(user), permissionsVersion: 1 }), null);
  assert.equal(await recheckToken({ ...tokenOf(user), userId: "gone" }), null);
});

test("a finished setup counts from the next request", async () => {
  const user = await makeUser({ status: "active", passwordHash: "x", totpEnabled: true });
  const token = await recheckToken(tokenOf(user));
  assert.equal(setupComplete(tokenOf(user)), false);
  assert.equal(setupComplete(token!), true);
});

/* ---------- logging in with a password ---------- */

const PASSWORD = "vier losse woorden samen";
const QUICK_HASH = bcrypt.hashSync(PASSWORD, 4);
const ADDRESS = "192.0.2.10";

async function colleague(v: Partial<typeof users.$inferInsert> = {}) {
  const secret = generateSecret();
  const user = await makeUser({
    status: "active",
    passwordHash: QUICK_HASH,
    totpEnabled: true,
    totpSecretEncrypted: await encryptSecret(secret),
    ...v,
  });
  return { user, code: () => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate() };
}
const attempt = (v: Partial<Parameters<typeof passwordLogin>[0]>) =>
  passwordLogin({ email: "", password: PASSWORD, code: "000000", address: ADDRESS, ...v });
const later = (minutes: number) =>
  db.update(rateLimits).set({
    updatedAt: sql`${rateLimits.updatedAt} - ${sql.raw(`interval '${minutes} minutes'`)}`,
  });

test("the right password and code let a colleague in, and capitals in the address do not matter", async () => {
  const { user, code } = await colleague({ email: "planner@test.invalid" });
  const result = await attempt({ email: " Planner@Test.invalid", code: code() });
  assert.deepEqual(result, { ok: true, user: { id: user.id, email: user.email, name: user.name } });
  assert.equal((await db.select().from(auditLog))[0]!.action, "auth.password_signin");
});

test("a recovery code lets someone in once", async () => {
  const { user } = await colleague();
  const [code] = await generateAndPersist(user.id);
  assert.equal((await attempt({ email: user.email, code })).ok, true);
  assert.equal((await attempt({ email: user.email, code })).ok, false);
});

test("a blocked colleague does not get in", async () => {
  const { user, code } = await colleague({ status: "disabled" });
  assert.equal((await attempt({ email: user.email, code: code() })).ok, false);
});

test("a few typing mistakes cost nothing", async () => {
  const { user, code } = await colleague();
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(await attempt({ email: user.email, password: "typfout" }), {
      ok: false,
      retryAfterSec: 0,
    });
  }
  assert.equal((await attempt({ email: user.email, code: code() })).ok, true);
  // And the count starts again.
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await attempt({ email: user.email }), { ok: false, retryAfterSec: 0 });
  }
});

test("more wrong tries have to wait, longer each time, and even the right password waits", async () => {
  const { user, code } = await colleague();
  const waits: number[] = [];
  for (let i = 0; i < 9; i++) {
    const result = await attempt({ email: user.email });
    assert.equal(result.ok, false);
    if (!result.ok && result.retryAfterSec) {
      waits.push(Math.ceil(result.retryAfterSec / 30));
      await later(result.retryAfterSec / 60);
      await attempt({ email: user.email });
    }
  }
  assert.deepEqual(waits, [1, 2, 4, 8]);
  assert.equal((await attempt({ email: user.email, code: code() })).ok, false);
  await later(15);
  assert.equal((await attempt({ email: user.email, code: code() })).ok, true);
});

test("many tries at the same moment are counted too", async () => {
  const { user } = await colleague();
  const results = await Promise.all(
    Array.from({ length: 12 }, () => attempt({ email: user.email, password: "typfout" })),
  );
  assert.equal(results.filter((r) => !r.ok && r.retryAfterSec === 0).length, 5);
});

test("two people at the same moment do not keep each other waiting", async () => {
  const { user, code } = await colleague();
  await attempt({ email: user.email, password: "typfout" });
  await later(-0.1); // that try was stored after this one had started
  assert.equal((await attempt({ email: user.email, code: code() })).ok, true);
});

test("one network address cannot go on trying account after account", async () => {
  for (let i = 0; i < 30; i++) await takeAttempt("login_address", ADDRESS);
  const { user, code } = await colleague();
  const here = await attempt({ email: user.email, code: code() });
  assert.ok(!here.ok && here.retryAfterSec > 0);
  assert.equal((await attempt({ email: user.email, code: code(), address: "192.0.2.11" })).ok, true);
});

test("an office where everybody logs in from one network address is not stopped", async () => {
  const { user, code } = await colleague();
  for (let i = 0; i < 35; i++) {
    assert.equal((await attempt({ email: user.email, code: code() })).ok, true);
  }
});

test("an address without an account gets the same answers in about the same time", async () => {
  const { user } = await colleague({ passwordHash: await hashPassword(PASSWORD) });
  const answers = async (email: string) => {
    const started = performance.now();
    const list = [];
    for (let i = 0; i < 6; i++) {
      const result = await attempt({ email, password: "typfout" });
      // In half minutes: on a busy machine the waiting time already counts down.
      list.push(result.ok || Math.ceil(result.retryAfterSec / 30));
    }
    return { list, ms: performance.now() - started };
  };
  const known = await answers(user.email);
  const unknown = await answers("nobody@test.invalid");
  assert.deepEqual(unknown.list, known.list);
  assert.ok(unknown.ms > known.ms / 3, `${unknown.ms} ms against ${known.ms} ms`);
});

test("a limiter that fails is logged and does not stop anybody from logging in", async () => {
  const { user, code } = await colleague();
  await db.execute(sql`alter table rate_limits rename to rate_limits_away`);
  try {
    assert.equal((await attempt({ email: user.email, code: code() })).ok, true);
    assert.deepEqual(await checkLoginLimit("magic_link_email", user.email), { ok: true, remaining: 0 });
  } finally {
    await db.execute(sql`alter table rate_limits_away rename to rate_limits`);
  }
  assert.ok((await db.select().from(errorLog)).length > 0);
});

/* ---------- a login link by mail ---------- */

test("only an active account gets a login mail, a few at a time", async () => {
  const user = await makeUser({ status: "active", kind: "chef" });
  const invited = await makeUser({ status: "invited" });
  assert.equal(await mayGetLoginMail(invited.email), false);
  assert.equal(await mayGetLoginMail("nobody@test.invalid"), false);
  const answers = [];
  for (let i = 0; i < 6; i++) answers.push(await mayGetLoginMail(user.email));
  assert.deepEqual(answers, [true, true, true, true, true, false]);
});

/* ---------- the login mail ---------- */

const LINK = "https://app.test.invalid/api/auth/callback/resend?token=secret-token";
const PERSON = "chef@kitchen.example";

/** Ask for a login mail with these settings. Answers with what is on record afterwards. */
async function askLoginMail(identifier: string, settings: Record<string, string> = {}) {
  const { APP_ENV, MAIL_REDIRECT_TO } = process.env;
  Object.assign(process.env, settings);
  try {
    await sendLoginMail({ identifier, url: LINK });
  } finally {
    for (const [name, value] of Object.entries({ APP_ENV, MAIL_REDIRECT_TO })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const [record] = await db.select().from(emailMessages);
  return { record, errors: await db.select().from(errorLog) };
}

test("the login mail brings the link to the person and is on record", async () => {
  const { record, errors } = await askLoginMail(PERSON, { APP_ENV: "production" });
  assert.deepEqual(mails.map((m) => m.to), [[PERSON]]);
  assert.ok(mails[0]!.html.includes(LINK.replace("&", "&amp;")));
  assert.deepEqual([record!.toEmail, record!.template, record!.status], [PERSON, "MagicLinkEmail", "sent"]);
  assert.equal(errors.length, 0);
});

for (const [what, settings, sent, reason] of [
  ["held back", {}, 0, /niet de echte omgeving/],
  ["sent to the test mailbox", { MAIL_REDIRECT_TO: "tester@office.example" }, 1, /testmailbox/],
] as const) {
  test(`a login mail that was ${what} is an error that names the setting, never "sent"`, async (t) => {
    t.mock.method(console, "warn", () => {});
    const { record, errors } = await askLoginMail(PERSON, settings);
    assert.equal(mails.length, sent);
    assert.equal(record!.status, "suppressed");
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.severity, "critical");
    assert.match(errors[0]!.message, reason);
    assert.match(errors[0]!.message, /APP_ENV=production/);
    assert.doesNotMatch(errors[0]!.message, /kitchen|secret-token/);
  });
}

test("a refused login mail is in the error log, and the person sees the same screen", async () => {
  mailService.refuse = "daily limit for chef@test.invalid";
  const { errors } = await askLoginMail("chef@test.invalid");
  assert.equal(errors[0]!.message, "Inloglink niet aangekomen: daily limit for (adres)");
});

test("a login mail leaves without the database as well", async () => {
  await databaseDown(() => sendLoginMail({ identifier: "chef@test.invalid", url: LINK }));
  assert.equal(mails.length, 1);
});
