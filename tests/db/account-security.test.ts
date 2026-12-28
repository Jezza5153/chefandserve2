/** Your own password and authenticator, and what is closed until both are set. */
import assert from "node:assert/strict";
import { test } from "node:test";

import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import * as OTPAuth from "otpauth";

import SetupPage from "@/app/(admin)/admin/account/setup/page";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { disableAuthenticator, enrollAuthenticator, setOwnPassword } from "@/lib/own-credentials";
import { requireAnyRole, requireAuth, requirePermission, requireRole } from "@/lib/permissions";
import { countUnused, generateAndPersist } from "@/lib/recovery-codes";
import { encryptSecret, generateSecret } from "@/lib/totp";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";

import type { Session } from "next-auth";

useDatabase();

const OLD = "het oude wachtwoord";
const NEW = "een heel nieuw wachtwoord";
const codeFor = (secret: string) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
/** A code the authenticator does not show now, nor just before or after. */
function otherCode(secret: string): string {
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
  let code = 0;
  while (totp.validate({ token: String(code).padStart(6, "0"), window: 3 }) !== null) code++;
  return String(code).padStart(6, "0");
}

const me = (id: string, impersonator?: { id: string; name: string | null }) =>
  ({ id, kind: "internal", roles: [], impersonator }) as unknown as Session["user"];
const row = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

async function colleague() {
  const secret = generateSecret();
  const user = await makeUser({
    status: "active",
    passwordHash: bcrypt.hashSync(OLD, 4),
    totpEnabled: true,
    totpSecretEncrypted: await encryptSecret(secret),
  });
  return { user, secret };
}
const hasPassword = async (id: string, password: string) =>
  bcrypt.compare(password, (await row(id)).passwordHash ?? "");

/* ---------- password ---------- */

test("the first password needs nothing else", async () => {
  const user = await makeUser({ status: "active" });
  assert.deepEqual(await setOwnPassword(me(user.id), { password: NEW, current: "" }), {
    ok: true,
    replaced: false,
  });
  assert.ok(await hasPassword(user.id, NEW));
});

test("a password is only replaced with the current one or a current code", async () => {
  const { user, secret } = await colleague();
  for (const current of ["", "verkeerd", otherCode(secret)]) {
    assert.deepEqual(await setOwnPassword(me(user.id), { password: NEW, current }), {
      ok: false,
      error: "wrong-current",
    });
  }
  assert.ok(await hasPassword(user.id, OLD));

  assert.equal((await setOwnPassword(me(user.id), { password: NEW, current: OLD })).ok, true);
  assert.ok(await hasPassword(user.id, NEW));
  const again = await setOwnPassword(me(user.id), { password: OLD, current: codeFor(secret) });
  assert.equal(again.ok, true);
  assert.ok(await hasPassword(user.id, OLD));
});

test("a form that is sent twice saves the password once and shows no error", async () => {
  const newcomer = await makeUser({ status: "active" });
  const first = { password: NEW, current: "" };
  const both = await Promise.all([
    setOwnPassword(me(newcomer.id), first),
    setOwnPassword(me(newcomer.id), first),
  ]);
  for (const result of [...both, await setOwnPassword(me(newcomer.id), first)]) {
    assert.deepEqual(result, { ok: true, replaced: false });
  }

  const { user } = await colleague();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await setOwnPassword(me(user.id), { password: NEW, current: OLD }), {
      ok: true,
      replaced: true,
    });
  }
  assert.ok(await hasPassword(user.id, NEW));
});

test("guessing the current password stops after a few tries", async () => {
  const { user } = await colleague();
  for (let i = 0; i < 5; i++) await setOwnPassword(me(user.id), { password: NEW, current: "gok" });
  assert.deepEqual(await setOwnPassword(me(user.id), { password: NEW, current: OLD }), {
    ok: false,
    error: "too-many",
  });
});

/* ---------- authenticator ---------- */

test("the first authenticator is set up with a code from the app and gives recovery codes", async () => {
  const user = await makeUser({ status: "active", passwordHash: "x" });
  const secret = generateSecret();
  const wrong = await enrollAuthenticator(me(user.id), { secret, code: otherCode(secret) });
  assert.deepEqual(wrong, { ok: false, error: "wrong-code" });
  const done = await enrollAuthenticator(me(user.id), { secret, code: codeFor(secret) });
  assert.ok(done.ok && done.recoveryCodes.length === 8);
  assert.equal((await row(user.id)).totpEnabled, true);
});

test("an active authenticator and its recovery codes stay when somebody sets up another one", async () => {
  const { user } = await colleague();
  await generateAndPersist(user.id);
  const before = await row(user.id);
  const secret = generateSecret();
  assert.deepEqual(await enrollAuthenticator(me(user.id), { secret, code: codeFor(secret) }), {
    ok: false,
    error: "already-on",
  });
  assert.equal((await row(user.id)).totpSecretEncrypted, before.totpSecretEncrypted);
  assert.equal(await countUnused(user.id), 8);
});

test("switching the authenticator off takes a current code, and guessing stops after a few tries", async () => {
  const { user, secret } = await colleague();
  const wrong = otherCode(secret);
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await disableAuthenticator(me(user.id), wrong), { ok: false, error: "wrong-code" });
  }
  assert.deepEqual(await disableAuthenticator(me(user.id), codeFor(secret)), {
    ok: false,
    error: "too-many",
  });
  assert.equal((await row(user.id)).totpEnabled, true);

  const other = await colleague();
  assert.deepEqual(await disableAuthenticator(me(other.user.id), codeFor(other.secret)), {
    ok: true,
    factorType: "totp",
  });
  const after = await row(other.user.id);
  assert.equal(after.totpEnabled, false);
  assert.equal(after.totpSecretEncrypted, null);
});

test("nobody sets a password or authenticator for the person they are viewing as", async () => {
  const user = await makeUser({ status: "active" });
  const viewing = me(user.id, { id: "admin", name: null });
  const secret = generateSecret();
  const refused = { ok: false, error: "viewing-as" };
  assert.deepEqual(await setOwnPassword(viewing, { password: NEW, current: "" }), refused);
  assert.deepEqual(await enrollAuthenticator(viewing, { secret, code: codeFor(secret) }), refused);
  assert.deepEqual(await disableAuthenticator(viewing, codeFor(secret)), refused);
  assert.equal((await row(user.id)).passwordHash, null);
});

/* ---------- closed until both are set ---------- */

const change = (user: Partial<Session["user"]>) => {
  const session = login.session as Session;
  login.session = { ...session, user: { ...session.user, ...user } };
};

test("without a password or 2FA every rights check leads to the setup", async () => {
  await signIn({ role: "owner" });
  for (const missing of [{ hasPassword: false }, { totpEnabled: false }]) {
    change({ hasPassword: true, totpEnabled: true, ...missing });
    for (const check of [
      () => requirePermission("account", "settings"),
      () => requireRole("owner"),
      () => requireAnyRole(["owner"]),
    ]) {
      assert.equal(await redirectOf(check()), "/admin/account/setup");
    }
    assert.ok(await requireAuth()); // what the setup pages ask
  }
});

test("the setup leads to the missing step and, when all is done, to the portal", async () => {
  const user = await signIn({ role: "owner" });
  change({ hasPassword: false, totpEnabled: false });
  assert.equal(await redirectOf(SetupPage()), "/admin/account/setup/password");
  await db.update(users).set({ passwordHash: "x" }).where(eq(users.id, user.id));
  assert.equal(await redirectOf(SetupPage()), "/admin/account/setup/2fa");
  await db.update(users).set({ totpEnabled: true }).where(eq(users.id, user.id));
  change({ hasPassword: true, totpEnabled: true });
  assert.equal(await redirectOf(SetupPage()), "/admin/business");
  assert.ok(await requirePermission("account", "settings"));
});

test("chefs and klanten have no setup", async () => {
  await signIn({ role: "chef", grants: [], user: { kind: "chef" } });
  change({ hasPassword: false, totpEnabled: false });
  assert.ok(await requireRole("chef"));
});

test("a super admin can view as a colleague who has not finished the setup", async () => {
  const newcomer = await signIn({ role: "owner" });
  const admin = await signIn({ role: "super_admin", grants: [] });
  cookieJar.set("cs_impersonate_target", newcomer.id);
  cookieJar.set("cs_impersonate_actor", admin.id);
  try {
    const session = await requirePermission("account", "settings");
    assert.equal(session.user.id, newcomer.id);
    assert.equal(session.user.impersonator?.id, admin.id);
  } finally {
    cookieJar.clear();
  }
});
