/**
 * Server-side permission helpers.
 *
 * Usage in a server component / server action:
 *   import { requireRole, hasPermission, requireAuth } from "@/lib/permissions";
 *   const session = await requireRole("super_admin");      // throws/redirects if not
 *   if (await hasPermission(session, "chefs", "write")) { ... }
 *
 * Permissions are loaded once per request from DB. We don't put individual
 * permissions in the JWT — only role keys. This keeps the JWT small and lets
 * permission changes take effect immediately (paired with permissionsVersion).
 */

import { headers } from "next/headers";
import { cache } from "react";
import { eq, inArray } from "drizzle-orm";

import { auth } from "@/lib/auth";
import { setupComplete } from "@/lib/auth-guard";
import { consentMissing } from "@/lib/consent";
import { db } from "@/lib/db/client";
import { permissions, rolePermissions, roles, userPermissions } from "@/lib/db/schema";
import { CATALOG } from "@/lib/rbac/catalog";
import { applyImpersonation } from "@/lib/domain/impersonation";
import { leave, rememberPage } from "@/lib/go-to";

import type { Session } from "next-auth";

/* ------------------------------------------------------------------------- */

export type RoleKey = "super_admin" | "owner" | "planner" | (string & {}); // open for future roles

/** Default landing path per role. Used after login. */
export function defaultLandingFor(roleKeys: string[]): string {
  if (roleKeys.includes("super_admin")) return "/admin/system";
  if (roleKeys.includes("owner")) return "/admin/business";
  if (roleKeys.includes("planner")) return "/admin/planning";
  if (roleKeys.includes("chef")) return "/chef";
  if (roleKeys.includes("client")) return "/client";
  return "/admin";
}

/** Default landing path per user kind — used when a session has no roles yet. */
export function defaultLandingForKind(
  kind: "internal" | "chef" | "client",
): string {
  if (kind === "chef") return "/chef";
  if (kind === "client") return "/client";
  return "/admin";
}

/** True if the session has ANY of the listed roles. */
export function hasRole(
  session: Session | null,
  ...required: RoleKey[]
): boolean {
  if (!session?.user?.roles) return false;
  return required.some((r) => session.user.roles.includes(r));
}

/**
 * The login check, once per page view: the layout, the page and its parts all ask. React's
 * `cache()` lives as long as one render on the server. A next request, an action and an API route
 * always check again.
 */
export const loggedIn = cache(() => auth());

/** The person whose pages these are, and whether they still have to agree to the privacy text. */
const currentPerson = cache(async () => {
  const real = await loggedIn();
  if (!real?.user) return null;
  // Phase B: overlay impersonation (no-op unless a super_admin is actively
  // impersonating). Safe fallback to `real` on any failure.
  const session = (await applyImpersonation(real)) ?? real;
  return { session, mustAgree: await consentMissing(session.user) };
});

/**
 * Server helper — get the current session or redirect to /login.
 * Use in any server component that requires auth.
 */
export async function requireAuth(nextPath = "/admin"): Promise<Session> {
  const person = await currentPerson();
  if (!person) leave(`/login?next=${encodeURIComponent(nextPath)}`);
  await rememberPage();
  if (person.mustAgree) await toPrivacyPage(person.session);
  return person.session;
}

/**
 * With AVG_CONSENT_ENFORCED on, a chef or klant who has not agreed yet can only use
 * the privacy page of the portal; the layout asks for the agreement there. Logging
 * out and stopping "Bekijk als" do not come through here, so they always work.
 */
async function toPrivacyPage(session: Session): Promise<void> {
  const privacyPage = `/${session.user.kind}/privacy`;
  const path = (await headers()).get("x-cs-pathname"); // set by the proxy
  if (path === privacyPage) return;
  leave(path ? `${privacyPage}?next=${encodeURIComponent(path)}` : privacyPage);
}

/**
 * Colleagues first set a password and 2FA, on pages that only ask for `requireAuth`.
 * Under "Bekijk als" the real person has done that, not necessarily the other one.
 */
function requireSetup(session: Session): void {
  if (!session.user.impersonator && !setupComplete(session.user)) {
    leave("/admin/account/setup");
  }
}

/**
 * Server helper — verify the session has the required role. super_admin
 * bypasses all role checks (founder rule: super_admin sees everything).
 * Otherwise redirect to the user's default landing (no blank pages).
 *
 * Pass `{ strict: true }` to disable the super_admin bypass — useful when
 * a route should be visible to a SPECIFIC role only (e.g. an
 * impersonation-warning banner shown only to owners).
 */
export async function requireRole(
  required: RoleKey,
  nextPath = "/admin",
  options: { strict?: boolean } = {},
): Promise<Session> {
  const session = await requireAuth(nextPath);
  requireSetup(session);
  const allowed =
    hasRole(session, required) ||
    (!options.strict && hasRole(session, "super_admin"));
  if (!allowed) {
    leave(defaultLandingFor(session.user.roles));
  }
  return session;
}

/**
 * Like requireRole, but allows ANY of several roles. super_admin still bypasses
 * unless { strict: true }. Used where multiple roles share a surface — e.g. chef
 * editing, the form-builder, and reminders are open to owner AND planner.
 */
export async function requireAnyRole(
  required: RoleKey[],
  nextPath = "/admin",
  options: { strict?: boolean } = {},
): Promise<Session> {
  const session = await requireAuth(nextPath);
  requireSetup(session);
  const allowed =
    hasRole(session, ...required) ||
    (!options.strict && hasRole(session, "super_admin"));
  if (!allowed) {
    leave(defaultLandingFor(session.user.roles));
  }
  return session;
}

/**
 * Permission-gated guard (PR-RBAC C2) — the permission-based successor to
 * requireRole/requireAnyRole. Redirects to the user's landing on deny (no blank
 * pages); super_admin always passes (holds all). Dormant until the gate-flip
 * (C3) swaps the role-name gates to call this.
 *
 * No `strict` option by design: today's `{ strict: true }` system pages map to
 * system permissions that only super_admin holds, so the bypass is correct.
 */
export async function requirePermission(
  resource: string,
  action: string,
  nextPath = "/admin",
): Promise<Session> {
  const session = await requireAuth(nextPath);
  requireSetup(session);
  if (hasRole(session, "super_admin")) return session; // bypass — holds all
  if (await hasPermission(session, resource, action)) return session;
  leave(defaultLandingFor(session.user.roles));
}

/**
 * Worker/route-safe core of the effective-permission computation (PR-RBAC-1):
 *   effective = (role grants ∪ user grants) − user revokes
 *
 * Revoke is final/subtractive (an explicit deny always wins). super_admin is handled
 * by the callers (they short-circuit before this runs). No request or session needed —
 * callable from server actions, API routes, AND the AI assistant runtime, which acts
 * on the owner's behalf and must inherit EXACTLY this set (never more). The single
 * source of truth for "what can this user actually do".
 */
export async function computeEffectivePermissionSet(
  userId: string,
  roleKeys: string[],
): Promise<Set<string>> {
  const set = new Set<string>();
  // Side by side: this stands in front of every page of the office.
  const [rolePerms, overrides] = await Promise.all([
    roleKeys.length > 0
      ? db
          .select({ resource: permissions.resource, action: permissions.action })
          .from(permissions)
          .innerJoin(rolePermissions, eq(rolePermissions.permissionId, permissions.id))
          .innerJoin(roles, eq(roles.id, rolePermissions.roleId))
          .where(inArray(roles.key, roleKeys))
      : [],
    db
      .select({
        resource: userPermissions.resource,
        action: userPermissions.action,
        effect: userPermissions.effect,
      })
      .from(userPermissions)
      .where(eq(userPermissions.userId, userId)),
  ]);
  for (const p of rolePerms) set.add(`${p.resource}.${p.action}`);
  for (const o of overrides) {
    const key = `${o.resource}.${o.action}`;
    if (o.effect === "grant") set.add(key);
    else set.delete(key); // revoke wins, even over a role grant
  }
  return set;
}

/**
 * Per-request memoized wrapper around {@link computeEffectivePermissionSet}. React
 * cache() memoizes per request lifecycle, so N gate checks in one render do ONE pair
 * of indexed queries (not N). Keyed on userId + the sorted role-key CSV so an
 * impersonated effective user doesn't collide.
 */
const loadEffectivePermissionSet = cache(
  (userId: string, roleKeysCsv: string): Promise<Set<string>> =>
    computeEffectivePermissionSet(userId, roleKeysCsv.split(",").filter(Boolean)),
);

/**
 * True if the session's roles + per-user overrides grant the permission.
 * super_admin holds everything (bypass — never revoke-locked out). Permissions
 * are loaded once per request (memoized), NOT stored in the JWT, so role/override
 * edits take effect immediately (paired with permissionsVersion invalidation).
 *
 * Dormant until the gate-flip (PR-RBAC C3) wires requirePermission to call this.
 */
export async function hasPermission(
  session: Session | null,
  resource: string,
  action: string,
): Promise<boolean> {
  if (!session?.user?.roles?.length) return false;
  if (session.user.roles.includes("super_admin")) return true; // bypass — holds all
  const roleKeysCsv = [...session.user.roles].sort().join(",");
  const set = await loadEffectivePermissionSet(session.user.id, roleKeysCsv);
  return set.has(`${resource}.${action}`);
}

/**
 * The user's FULL effective permission-key set ("resource.action"). super_admin
 * → the entire catalog (holds all). Used by the RBAC management layer to build
 * the actor for the escalation guards, and by editor UIs to show held perms.
 */
export async function effectivePermissionKeys(
  session: Session | null,
): Promise<Set<string>> {
  if (!session?.user?.roles?.length) return new Set();
  if (session.user.roles.includes("super_admin")) {
    return new Set(CATALOG.map((p) => p.key));
  }
  const roleKeysCsv = [...session.user.roles].sort().join(",");
  return loadEffectivePermissionSet(session.user.id, roleKeysCsv);
}
