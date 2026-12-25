/**
 * Setting and replacing your own password and authenticator.
 *
 * An open session alone is not enough to replace them: that takes the current
 * password or a current code. The first time there is nothing to ask for yet.
 *
 * None of this ends the session: `permissionsVersion` stays the same.
 */

import { and, eq, isNull } from "drizzle-orm";

import { checkCode, checkLoginLimit } from "@/lib/auth-guard";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { hashPassword, verifyPassword } from "@/lib/passwords";
import { clearAll, generateAndPersist } from "@/lib/recovery-codes";
import { encryptSecret, verifyCode } from "@/lib/totp";

import type { Session } from "next-auth";

type Refusal =
  | "viewing-as" // "Bekijk als": these belong to the other person
  | "too-many"
  | "wrong-current"
  | "wrong-code"
  | "already-on";
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: Refusal };

const refuse = (error: Refusal) => ({ ok: false, error }) as const;

const load = async (userId: string) =>
  (await db.select().from(users).where(eq(users.id, userId)).limit(1))[0];

/** Must this person show their current password or a code before choosing a new password? */
export async function passwordNeedsProof(userId: string): Promise<boolean> {
  const user = await load(userId);
  return Boolean(user?.passwordHash || user?.totpEnabled);
}

/** `password` has been through `validatePassword`. */
export async function setOwnPassword(
  me: Session["user"],
  input: { password: string; current: string },
): Promise<Result<{ replaced: boolean }>> {
  if (me.impersonator) return refuse("viewing-as");
  const user = await load(me.id);
  if (!user) return refuse("wrong-current");

  const replaced = Boolean(user.passwordHash || user.totpEnabled);
  if (replaced) {
    if (!(await checkLoginLimit("totp_verify", user.id)).ok) return refuse("too-many");
    const proven =
      (await verifyPassword(input.current, user.passwordHash)) ||
      (await checkCode(user, input.current)) !== null;
    if (!proven) {
      // The same form sent twice: by now this is the current password.
      return (await verifyPassword(input.password, user.passwordHash))
        ? { ok: true, replaced: input.current !== "" }
        : refuse("wrong-current");
    }
  }

  const now = new Date();
  const [saved] = await db
    .update(users)
    .set({ passwordHash: await hashPassword(input.password), passwordSetAt: now, updatedAt: now })
    .where(
      and(
        eq(users.id, user.id),
        user.passwordHash ? eq(users.passwordHash, user.passwordHash) : isNull(users.passwordHash),
      ),
    )
    .returning({ id: users.id });
  // Not saved: the password changed in the meantime, so look again.
  return saved ? { ok: true, replaced } : setOwnPassword(me, input);
}

/** Only when none is active: replacing one starts with `disableAuthenticator`. */
export async function enrollAuthenticator(
  me: Session["user"],
  input: { secret: string; code: string },
): Promise<Result<{ recoveryCodes: string[] }>> {
  if (me.impersonator) return refuse("viewing-as");
  if (!verifyCode(input.secret, input.code)) return refuse("wrong-code");

  const now = new Date();
  const [saved] = await db
    .update(users)
    .set({
      totpSecretEncrypted: await encryptSecret(input.secret),
      totpEnabled: true,
      totpEnrolledAt: now,
      updatedAt: now,
    })
    .where(and(eq(users.id, me.id), eq(users.totpEnabled, false)))
    .returning({ id: users.id });
  if (!saved) return refuse("already-on");
  return { ok: true, recoveryCodes: await generateAndPersist(me.id) };
}

/** `factor`: a current code or a recovery code. */
export async function disableAuthenticator(
  me: Session["user"],
  factor: string,
): Promise<Result<{ factorType: "totp" | "recovery" }>> {
  if (me.impersonator) return refuse("viewing-as");
  if (!(await checkLoginLimit("totp_verify", me.id)).ok) return refuse("too-many");
  const user = await load(me.id);
  const factorType = user ? await checkCode(user, factor) : null;
  if (!factorType) return refuse("wrong-code");

  await db
    .update(users)
    .set({ totpSecretEncrypted: null, totpEnabled: false, totpEnrolledAt: null, updatedAt: new Date() })
    .where(eq(users.id, me.id));
  await clearAll(me.id);
  return { ok: true, factorType };
}
