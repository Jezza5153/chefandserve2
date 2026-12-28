/**
 * The decisions behind logging in, apart from Auth.js so they can be tested.
 * `auth.ts` only connects them to the library.
 *
 * The proxy (`src/proxy.ts`) loads this too, through `auth.ts`, on every request of a portal: keep it light.
 */

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, errorLog, roles, userRoles, users } from "@/lib/db/schema";
import { verifyPassword } from "@/lib/passwords";
import {
  type AttemptScope,
  checkRateLimit,
  clearAttempts,
  type RateLimitResult,
  type RateLimitScope,
  returnAttempt,
  takeAttempt,
} from "@/lib/rate-limit";
import { verifyAndConsume } from "@/lib/recovery-codes";
import { decryptSecret, verifyCode } from "@/lib/totp";

export async function loadUserWithRoles(email: string) {
  const lowered = email.trim().toLowerCase();
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, lowered))
    .limit(1);

  if (!user) return null;

  const roleRows = await db
    .select({ key: roles.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id));

  return {
    ...user,
    roles: roleRows.map((r) => r.key),
  };
}

/* ---------- an existing login ----------------------------------------- */

/**
 * Check on every request whether an existing login still holds. `null` ends it:
 * user gone, blocked, or rights changed (permissionsVersion).
 *
 * Auth.js removes the login cookie when its jwt callback throws, so a failed
 * request must not reach it. The login then stays exactly as it was, and the next
 * request checks again.
 */
export async function recheckToken<T extends Record<string, unknown>>(
  token: T,
  refreshRoles = false,
): Promise<T | null> {
  const { userId, email } = token as { userId?: unknown; email?: unknown };
  if (typeof userId !== "string" || !userId) return token;
  try {
    const [current] = await db
      .select({
        permissionsVersion: users.permissionsVersion,
        status: users.status,
        totpEnabled: users.totpEnabled,
        passwordHash: users.passwordHash,
        totpEnrolledAt: users.totpEnrolledAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (
      !current ||
      current.status !== "active" ||
      current.permissionsVersion !== token.permissionsVersion
    ) {
      return null; // forces re-login
    }
    const refreshed =
      refreshRoles && typeof email === "string" ? await loadUserWithRoles(email) : null;
    return {
      ...token,
      ...(refreshed && {
        roles: refreshed.roles,
        permissionsVersion: refreshed.permissionsVersion,
      }),
      // Keep the gate flags fresh, so finishing the setup or switching 2FA off
      // counts at once, without a permissionsVersion bump.
      totpEnabled: Boolean(current.totpEnabled),
      hasPassword: Boolean(current.passwordHash),
      totpEnrolledAtMs: current.totpEnrolledAt?.getTime() ?? null,
    };
  } catch (error) {
    console.error("[auth] login check failed, login kept as it was:", error);
    return token;
  }
}

/** Colleagues first set a password and 2FA. Chefs and klanten have no such step. */
export function setupComplete(user: {
  kind?: string;
  hasPassword?: boolean;
  totpEnabled?: boolean;
}): boolean {
  return user.kind === "chef" || user.kind === "client" || Boolean(user.hasPassword && user.totpEnabled);
}

/* ---------- logging in ------------------------------------------------ */

async function logLimiterFailure(scope: string, error: unknown): Promise<void> {
  console.error(`[auth] rate limiter failed (${scope}), login allowed:`, error);
  await db
    .insert(errorLog)
    .values({
      message: `Login limiter failed (${scope}): ${error instanceof Error ? error.message : "unknown"}`,
      severity: "error",
      url: "/login",
    })
    .catch(() => {});
}

/** For the login pages: a broken limiter is logged and never keeps people out. */
export async function checkLoginLimit(
  scope: RateLimitScope,
  identifier: string,
): Promise<RateLimitResult> {
  try {
    return await checkRateLimit(scope, identifier);
  } catch (error) {
    await logLimiterFailure(scope, error);
    return { ok: true, remaining: 0 };
  }
}

/**
 * May this address get a login link? Active accounts only, a few mails at a time.
 * The visitor sees the same page either way.
 */
export async function mayGetLoginMail(email: string): Promise<boolean> {
  const gate = await checkLoginLimit("login_mail", email.trim().toLowerCase());
  if (!gate.ok) return false;
  const user = await loadUserWithRoles(email);
  return user?.status === "active";
}

/** Seconds to wait before the next try, or 0. */
async function waitFor(scope: AttemptScope, identifier: string): Promise<number> {
  try {
    const gate = await takeAttempt(scope, identifier);
    return gate.ok ? 0 : gate.retryAfterSec;
  } catch (error) {
    await logLimiterFailure(scope, error);
    return 0;
  }
}

/** Which kind of code this is: from the authenticator, a recovery code (used up here), or wrong. */
export async function checkCode(
  user: { id: string; totpSecretEncrypted: string | null },
  raw: string,
): Promise<"totp" | "recovery" | null> {
  const digits = raw.replace(/\s+/g, "");
  if (/^\d{6}$/.test(digits) && user.totpSecretEncrypted) {
    try {
      if (verifyCode(await decryptSecret(user.totpSecretEncrypted), digits)) return "totp";
    } catch {
      // unreadable secret: only a recovery code can help
    }
  }
  return (await verifyAndConsume(user.id, raw)) ? "recovery" : null;
}

export type PasswordLoginResult =
  | { ok: true; user: { id: string; email: string; name: string | null } }
  | { ok: false; retryAfterSec: number };

/**
 * Log in with e-mail, password and a code (authenticator or recovery code).
 *
 * Every try counts per account and per network address, before anything is checked.
 * A refusal looks the same for a wrong password, a wrong code and an address without
 * an account; so does the waiting time, because the limiter only looks at what was typed.
 */
export async function passwordLogin(input: {
  email: string;
  password: string;
  code: string;
  /** Network address; "unknown" is not counted, everybody would share it. */
  address: string;
}): Promise<PasswordLoginResult> {
  const refused: PasswordLoginResult = { ok: false, retryAfterSec: 0 };
  const email = input.email.trim().toLowerCase();
  if (!email || !input.password || !input.code) return refused;

  const countAddress = input.address !== "unknown";
  const wait =
    (countAddress && (await waitFor("login_address", input.address))) ||
    (await waitFor("login_account", email));
  if (wait) return { ok: false, retryAfterSec: wait };

  const found = await loadUserWithRoles(email);
  const user = found?.status === "active" && found.totpSecretEncrypted ? found : null;
  const passwordOk = await verifyPassword(input.password, user?.passwordHash);
  const factorType = user && passwordOk ? await checkCode(user, input.code) : null;

  // Best effort. The factor makes a login with a recovery code (the "lost
  // authenticator" way in) visible, as /verify-2fa does.
  await db
    .insert(auditLog)
    .values({
      userId: factorType && user ? user.id : null,
      action: factorType ? "auth.password_signin" : "auth.password_signin_failed",
      resource: "users",
      resourceId: found?.id,
      after: factorType ? { factorType } : null,
    })
    .catch(() => {});
  if (!user || !factorType) return refused;

  try {
    await clearAttempts("login_account", email);
    if (countAddress) await returnAttempt("login_address", input.address);
  } catch (error) {
    await logLimiterFailure("login_account", error);
  }
  return { ok: true, user: { id: user.id, email: user.email, name: user.name ?? null } };
}
