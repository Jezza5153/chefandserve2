/**
 * Impersonation — super_admin can act as any other user.
 *
 * STATUS: live. "Bekijk als" is wired end-to-end — cookie-based target/actor,
 * effectiveSession() swaps the session per request, every impersonated write is
 * audited with the actor behind it, a middleware denylist blocks sensitive
 * paths, and assertImpersonationAllowed() is a second-layer block on
 * destructive actions (erasure, payroll, user disable, irreversible cancel).
 *
 *
 * Use cases:
 *   - Debug a chef's "why don't I see this shift?" by viewing as them
 *   - Verify client portal looks right before activating their access
 *   - Repro bugs reported by users
 *
 * Implementation:
 *   - super_admin POSTs to /api/impersonate/[userId]
 *   - Server sets two HttpOnly cookies:
 *       cs_impersonate_target=<targetUserId>     (the user to act as)
 *       cs_impersonate_actor=<super_admin_id>    (so we know who's behind it)
 *   - Subsequent requests: a server helper `effectiveSession()` reads these
 *     cookies and returns the target user's session data (loaded from DB)
 *     while preserving the actor info for audit-logging.
 *   - Banner component on every page shows "Impersonating: <name> — stop"
 *   - "Stop impersonating" clears cookies, returns to super_admin session
 *
 * Audit:
 *   - Every impersonation start writes to audit_log: impersonation.start
 *   - Stop writes: impersonation.stop
 *   - Mutations DURING impersonation tag audit_log with actor_id field
 *     (we already capture this — actingUserId in server actions is the
 *     impersonator's own id, the audit entry shows what was done as which user)
 *
 * Safety:
 *   - Cookies are HttpOnly + SameSite=Lax + Secure (production)
 *   - Only super_admin can START — middleware checks the actor cookie was set
 *     by a super_admin during this Auth.js session
 *   - Cannot impersonate another super_admin (prevents privilege confusion)
 *   - Auto-expire after 1 hour
 */

import { cookies } from "next/headers";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { recordAuditCore } from "@/lib/audit";
import { roles, userRoles, users } from "@/lib/db/schema";

import type { Session } from "next-auth";

const IMPERSONATE_TARGET = "cs_impersonate_target";
const IMPERSONATE_ACTOR = "cs_impersonate_actor";
const IMPERSONATE_SID = "cs_impersonate_sid";
const COOKIE_MAX_AGE_SECONDS = 60 * 60; // 1 hour

export async function startImpersonation(
  targetUserId: string,
  actorUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (targetUserId === actorUserId) {
    return { ok: false, error: "Je kunt niet als jezelf meekijken." };
  }

  const target = await db.query.users.findFirst({
    where: eq(users.id, targetUserId),
  });
  if (!target) return { ok: false, error: "Deze gebruiker bestaat niet (meer)." };

  // Don't allow impersonating another super_admin (defence in depth)
  const targetRoles = await db
    .select({ key: roles.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, targetUserId));
  if (targetRoles.some((r) => r.key === "super_admin")) {
    return { ok: false, error: "Meekijken als een andere beheerder kan niet." };
  }

  // Correlation id shared by the start row, every impersonated write
  // (recordAuditFromRequest stamps after._imp) and the stop row — so a forensic
  // `WHERE after->>'_imp' = '…'` returns one whole "Bekijk als" session.
  const sessionId = crypto.randomUUID();
  const cookieOpts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    maxAge: COOKIE_MAX_AGE_SECONDS,
    path: "/",
  };
  const cookieStore = await cookies();
  cookieStore.set(IMPERSONATE_TARGET, targetUserId, cookieOpts);
  cookieStore.set(IMPERSONATE_ACTOR, actorUserId, cookieOpts);
  cookieStore.set(IMPERSONATE_SID, sessionId, cookieOpts);

  await recordAuditCore({
    userId: actorUserId,
    action: "impersonation.start",
    resource: "users",
    resourceId: targetUserId,
    after: { targetEmail: target.email, targetKind: target.kind, _imp: sessionId },
  });

  return { ok: true };
}

export async function stopImpersonation(): Promise<void> {
  const cookieStore = await cookies();
  const target = cookieStore.get(IMPERSONATE_TARGET)?.value;
  const actor = cookieStore.get(IMPERSONATE_ACTOR)?.value;
  const sessionId = cookieStore.get(IMPERSONATE_SID)?.value;

  cookieStore.delete(IMPERSONATE_TARGET);
  cookieStore.delete(IMPERSONATE_ACTOR);
  cookieStore.delete(IMPERSONATE_SID);

  if (target && actor) {
    await recordAuditCore({
      userId: actor,
      action: "impersonation.stop",
      resource: "users",
      resourceId: target,
      after: sessionId ? { _imp: sessionId } : null,
    });
  }
}

/** Returns active impersonation if any (server-only). */
export async function getImpersonation(): Promise<{
  targetUserId: string;
  actorUserId: string;
} | null> {
  const cookieStore = await cookies();
  const target = cookieStore.get(IMPERSONATE_TARGET)?.value;
  const actor = cookieStore.get(IMPERSONATE_ACTOR)?.value;
  if (!target || !actor) return null;
  return { targetUserId: target, actorUserId: actor };
}

/* ----- effective session overlay (Phase B) -------------------------------- */

/**
 * Overlay impersonation onto the REAL session. Returns a session shaped as the
 * target user (tagged `impersonator`) ONLY when every guard holds; otherwise
 * returns `real` unchanged. Defensive by construction: any missing cookie,
 * mismatch, or error → the real session, so normal login is never affected.
 *
 * Guards: real user is super_admin · actor cookie == real user id · target
 * exists + `status='active'` + is NOT super_admin. `requireAuth`/`requireRole`
 * call this so the whole app resolves the effective user from one place
 * (we never touch the Auth.js JWT callback).
 */
export async function applyImpersonation(real: Session | null): Promise<Session | null> {
  if (!real?.user) return real;
  if (!real.user.roles?.includes("super_admin")) return real;
  try {
    const imp = await getImpersonation();
    if (!imp) return real;
    if (imp.actorUserId !== real.user.id) return real;

    const target = await db.query.users.findFirst({
      where: eq(users.id, imp.targetUserId),
    });
    if (!target || target.status !== "active") return real;

    const targetRoleRows = await db
      .select({ key: roles.key })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, target.id));
    const roleKeys = targetRoleRows.map((r) => r.key);
    if (roleKeys.includes("super_admin")) return real; // never impersonate a super_admin

    return {
      ...real,
      user: {
        ...real.user,
        id: target.id,
        email: target.email,
        name: target.name,
        kind: target.kind,
        roles: roleKeys,
        totpEnabled: Boolean(target.totpEnabled),
        hasPassword: Boolean(target.passwordHash),
        impersonator: { id: real.user.id, name: real.user.name ?? null },
      },
    };
  } catch {
    return real; // safe fallback — impersonation never breaks a real session
  }
}

/**
 * Defense-in-depth guard for GENUINELY DESTRUCTIVE / irreversible actions
 * (AVG erasure + personal-data export, payroll mutations/export, user
 * disable / privilege grant, irreversible shift cancellation, …). Throws
 * `IMPERSONATION_DESTRUCTIVE_BLOCKED` when a super_admin "Bekijk als" session
 * is active (the `cs_impersonate_target` cookie is set).
 *
 * This is the SECOND layer behind the middleware denylist: even if a path is
 * missed there, the action itself aborts. Cookie-based (not session-based) so
 * it is a single source of truth that also covers session-less domain
 * functions. Request-scoped — outside a request (worker/script) it no-ops.
 */
export async function assertImpersonationAllowed(): Promise<void> {
  if (await isImpersonating()) throw new Error("IMPERSONATION_DESTRUCTIVE_BLOCKED");
}

/** The same question, for a page that answers with a sentence instead of an error. */
export async function isImpersonating(): Promise<boolean> {
  try {
    return Boolean((await cookies()).get(IMPERSONATE_TARGET)?.value);
  } catch {
    return false; // no request scope (worker/script) — never impersonated
  }
}
