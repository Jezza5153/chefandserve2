/**
 * /admin/system/users/[id] — user detail + admin actions.
 *
 * PR-C0. Super_admin only (matches the /admin/system/* role gate).
 *
 * Actions:
 *   - Reset 2FA (Fence 1: cookie revocation via permissionsVersion + cookie
 *     enrolledAtMs check)
 *
 * Future:
 *   - Disable / re-enable user
 *   - Change role
 *   - Force password reset
 */

import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { fieldClass } from "@/components/forms/Fields";
import { db } from "@/lib/db/client";
import { roles, userPermissions, userRoles, users } from "@/lib/db/schema";
import { changeUserLoginEmail, resetInternalUser2FA } from "@/lib/domain/auth-admin";
import { activatePortalUser, disablePortalUser } from "@/lib/domain/portal-invites";
import { formatDutchStamp } from "@/lib/dutch-time";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { activatedAnswer, answerUrl, PORTAL_ANSWERS, shownAnswer } from "@/lib/portal-answers";
import { CATALOG } from "@/lib/rbac/catalog";
import { assignRoles, setUserPermission } from "@/lib/rbac/manage";

import { AnswerNote } from "../../../business/AnswerNote";

export const metadata = { title: "Gebruiker", robots: { index: false } };
export const dynamic = "force-dynamic";

async function reset2FA(formData: FormData) {
  "use server";
  const session = await requirePermission("users", "write", "/admin/system/users");

  const targetUserId = String(formData.get("targetUserId") ?? "");
  const confirmationEmail = String(formData.get("confirmationEmail") ?? "")
    .trim()
    .toLowerCase();

  const target = await db.query.users.findFirst({
    where: eq(users.id, targetUserId),
  });
  if (!target) redirect(`/admin/system/users/${targetUserId}?error=not-found`);
  if (target.email.toLowerCase() !== confirmationEmail) {
    redirect(`/admin/system/users/${targetUserId}?error=confirmation-mismatch`);
  }

  const result = await resetInternalUser2FA({
    targetUserId,
    actingUserId: session.user.id,
  });

  if (!result.ok) {
    redirect(
      `/admin/system/users/${targetUserId}?error=${encodeURIComponent(result.error)}`,
    );
  }

  redirect(`/admin/system/users/${targetUserId}?reset=1`);
}

async function activateAccount(formData: FormData) {
  "use server";
  const session = await requirePermission("users", "write", "/admin/system/users");
  const targetUserId = String(formData.get("targetUserId") ?? "");
  const code = activatedAnswer(await activatePortalUser(targetUserId, session.user.id));
  const target = await db.query.users.findFirst({ where: eq(users.id, targetUserId), columns: { kind: true } });
  // Only a chef or client gets a welcome mail on activation, so for a colleague none has failed.
  const colleague = target?.kind === "internal" && code === "activated_no_email";
  // An account that is gone has no page of its own to say it on.
  const page = target ? `/admin/system/users/${targetUserId}` : "/admin/system/users";
  redirect(answerUrl(page, PORTAL_ANSWERS, colleague ? "activated_colleague" : code));
}

async function disableAccount(formData: FormData) {
  "use server";
  const session = await requirePermission("users", "write", "/admin/system/users");
  const targetUserId = String(formData.get("targetUserId") ?? "");

  // Lock-out guards: never let an admin disable their own account or the last
  // remaining super_admin (the "locked out of your own system" trap).
  if (targetUserId === session.user.id) {
    redirect(
      `/admin/system/users/${targetUserId}?error=${encodeURIComponent("Je kunt je eigen account niet uitschakelen.")}`,
    );
  }
  const targetRoles = await db
    .select({ key: roles.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, targetUserId));
  if (targetRoles.some((r) => r.key === "super_admin")) {
    const supers = await db
      .select({ userId: userRoles.userId })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(roles.key, "super_admin"));
    if (supers.length <= 1) {
      redirect(
        `/admin/system/users/${targetUserId}?error=${encodeURIComponent("Kan de enige super-admin niet uitschakelen.")}`,
      );
    }
  }

  await disablePortalUser(targetUserId, session.user.id);
  redirect(`/admin/system/users/${targetUserId}?dis=1`);
}

async function changeEmail(formData: FormData) {
  "use server";
  const session = await requirePermission("users", "write", "/admin/system/users");
  const targetUserId = String(formData.get("targetUserId") ?? "");
  const newEmail = String(formData.get("newEmail") ?? "");
  const res = await changeUserLoginEmail({
    targetUserId,
    newEmail,
    actingUserId: session.user.id,
  });
  redirect(
    res.ok
      ? `/admin/system/users/${targetUserId}?email=1`
      : `/admin/system/users/${targetUserId}?error=${encodeURIComponent(res.error)}`,
  );
}

async function manageRoles(formData: FormData) {
  "use server";
  const session = await requirePermission("users", "write", "/admin/system/users");
  const targetUserId = String(formData.get("targetUserId") ?? "");
  const roleKeys = formData.getAll("roleKey").map(String);
  // Shared, guarded path (G3/G4/G5 + version bump + audit live in manage.ts).
  const res = await assignRoles({ session, targetUserId, roleKeys });
  redirect(
    res.ok
      ? `/admin/system/users/${targetUserId}?roles=1`
      : `/admin/system/users/${targetUserId}?error=${encodeURIComponent(res.error)}`,
  );
}

async function setOverride(formData: FormData) {
  "use server";
  const session = await requirePermission("users", "write", "/admin/system/users");
  const targetUserId = String(formData.get("targetUserId") ?? "");
  const current = await db
    .select({
      resource: userPermissions.resource,
      action: userPermissions.action,
      effect: userPermissions.effect,
    })
    .from(userPermissions)
    .where(eq(userPermissions.userId, targetUserId));
  const curMap = new Map(current.map((c) => [`${c.resource}.${c.action}`, c.effect as string]));
  // Only apply changed perms (one version bump per change; manage.ts guards each).
  for (const p of CATALOG) {
    const submitted = String(formData.get(`effect_${p.key}`) ?? "");
    if (!submitted) continue; // perm not rendered in this form
    const cur = curMap.get(p.key) ?? "inherit";
    if (submitted !== cur) {
      await setUserPermission({
        session,
        targetUserId,
        resource: p.resource,
        action: p.action,
        effect: submitted as "grant" | "revoke" | "inherit",
      });
    }
  }
  redirect(`/admin/system/users/${targetUserId}?ovr=1`);
}

export default async function UserDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    reset?: string;
    error?: string;
    roles?: string;
    ovr?: string;
    dis?: string;
    email?: string;
    ok?: string;
    err?: string;
  }>;
}) {
  const session = await requirePermission("users", "read");
  const { id } = await params;
  const sp = await searchParams;

  const user = await db.query.users.findFirst({
    where: eq(users.id, id),
  });
  if (!user) notFound();

  const userRoleRows = await db
    .select({ key: roles.key, label: roles.label })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id));

  const allRoles = await db.select({ key: roles.key, label: roles.label }).from(roles);
  const currentRoleKeys = new Set(userRoleRows.map((r) => r.key));

  // Count active super_admins so we can warn if the target is the only one
  const allSuperAdmins = await db
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(roles.key, "super_admin"));
  const superAdminCount = allSuperAdmins.length;
  const targetIsOnlySuperAdmin =
    userRoleRows.some((r) => r.key === "super_admin") && superAdminCount <= 1;

  // C5 override editor: the target's effective perms + their current overrides.
  const targetEffective = await effectivePermissionKeys({
    user: { id: user.id, roles: userRoleRows.map((r) => r.key) },
  } as never);
  const overrideRows = await db
    .select({
      resource: userPermissions.resource,
      action: userPermissions.action,
      effect: userPermissions.effect,
    })
    .from(userPermissions)
    .where(eq(userPermissions.userId, user.id));
  const overrideMap = new Map(overrideRows.map((o) => [`${o.resource}.${o.action}`, o.effect as string]));
  const businessPerms = CATALOG.filter((p) => p.class === "business");

  const isSelfReset = session.user.id === user.id;
  const isActive = user.status === "active";
  const isSuperAdminTarget = userRoleRows.some((r) => r.key === "super_admin");
  // "Bekijk als" only works for an active, non-super_admin account (mirrors the
  // guard in applyImpersonation + the users-list button).
  const canImpersonate = isActive && !isSuperAdminTarget;

  const flashMsg = sp.reset === "1"
    ? `✓ 2FA gereset voor ${user.email}. Bij hun volgende request worden ze uitgelogd en moeten ze opnieuw een wachtwoord + 2FA instellen.`
    : sp.roles === "1"
      ? `✓ Rollen bijgewerkt voor ${user.email}. De sessie wordt bij hun volgende request vernieuwd.`
      : sp.ovr === "1"
        ? `✓ Individuele rechten bijgewerkt voor ${user.email}.`
        : sp.dis === "1"
          ? `✓ Toegang ingetrokken voor ${user.email}. Ze worden bij hun volgende request uitgelogd.`
          : sp.email === "1"
            ? `✓ Login-e-mailadres gewijzigd naar ${user.email}. Een eventuele lopende sessie wordt uitgelogd.`
            : null;

  const errorMsg =
    sp.error === "confirmation-mismatch"
      ? "E-mailbevestiging klopt niet — typfout?"
      : sp.error === "not-found"
        ? "Gebruiker niet meer gevonden."
        : sp.error
          ? decodeURIComponent(sp.error)
          : null;

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link
          href="/admin/system/users"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Terug naar gebruikers
        </Link>
      </div>

      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        System · user
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        {user.name ?? user.email}
      </h1>
      <p className="mt-2 text-sm text-ink-500">{user.email}</p>

      <AnswerNote answer={shownAnswer(PORTAL_ANSWERS, sp)} />
      {flashMsg ? (
        <p className="mt-6 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {flashMsg}
        </p>
      ) : null}
      {errorMsg ? (
        <p className="mt-6 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          ⚠ {errorMsg}
        </p>
      ) : null}

      {/* Identity */}
      <div className="mt-10 grid gap-4 md:grid-cols-2">
        <DetailCard label="Type">{user.kind}</DetailCard>
        <DetailCard label="Status">{user.status}</DetailCard>
        <DetailCard label="Rollen">
          {userRoleRows.length > 0
            ? userRoleRows.map((r) => r.label).join(", ")
            : "geen"}
        </DetailCard>
        <DetailCard label="Aangemaakt op">
          {formatDutchStamp(user.createdAt)}
        </DetailCard>
        <DetailCard label="2FA">
          {user.totpEnabled
            ? `Actief sinds ${user.totpEnrolledAt ? formatDutchStamp(user.totpEnrolledAt) : "—"}`
            : "Uit"}
        </DetailCard>
        <DetailCard label="Wachtwoord">
          {user.passwordHash
            ? `Ingesteld op ${user.passwordSetAt ? formatDutchStamp(user.passwordSetAt) : "—"}`
            : "Nog niet ingesteld"}
        </DetailCard>
      </div>

      {/* Toegang — activeer / Bekijk als / intrekken, all in one place. */}
      <section className="mt-12 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-serif text-xl text-ink-900">Toegang</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-700">
          {isActive
            ? "Dit account kan inloggen."
            : "Dit account is nog niet geactiveerd en kan niet inloggen of via “Bekijk als” bekeken worden. Activeer het hieronder."}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {!isActive ? (
            <form action={activateAccount}>
              <input type="hidden" name="targetUserId" value={user.id} />
              <button
                type="submit"
                className="rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
              >
                Activeer account
              </button>
            </form>
          ) : (
            <>
              {canImpersonate ? (
                <form method="POST" action={`/api/impersonate/${user.id}`}>
                  <button
                    type="submit"
                    className="rounded-full border border-burgundy/40 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy transition-colors hover:bg-burgundy/5"
                  >
                    Bekijk als
                  </button>
                </form>
              ) : null}
              {!isSelfReset && !isSuperAdminTarget ? (
                <form action={disableAccount}>
                  <input type="hidden" name="targetUserId" value={user.id} />
                  <button
                    type="submit"
                    className="rounded-full border border-ink-300 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-600 transition-colors hover:border-burgundy/40 hover:text-burgundy"
                  >
                    Toegang intrekken
                  </button>
                </form>
              ) : null}
            </>
          )}
        </div>

        {isActive && isSuperAdminTarget ? (
          <p className="mt-3 text-xs text-ink-500">
            Super-admins kun je niet &ldquo;bekijken als&rdquo; of uitschakelen
            &mdash; dat is bewust geblokkeerd.
          </p>
        ) : null}
      </section>

      {/* Login-e-mailadres — changes users.email (the login identity). */}
      <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-serif text-xl text-ink-900">Login-e-mailadres</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-700">
          Het adres waarmee deze gebruiker inlogt. Wijzigen logt een eventuele
          lopende sessie uit; daarna logt de gebruiker in met het nieuwe adres.
          {user.kind !== "internal"
            ? ` Dit staat los van het contact-e-mailadres op het ${user.kind}-profiel.`
            : null}
        </p>
        <form action={changeEmail} className="mt-4 flex flex-wrap items-end gap-3">
          <input type="hidden" name="targetUserId" value={user.id} />
          <label className="block">
            <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
              Nieuw e-mailadres
            </span>
            <input
              type="email"
              name="newEmail"
              required
              placeholder={user.email}
              autoComplete="off"
              className={`${fieldClass} min-w-[18rem] font-mono`}
            />
          </label>
          <button
            type="submit"
            className="rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
          >
            E-mail wijzigen
          </button>
        </form>
      </section>

      {/* Reset 2FA — only for internal users who have 2FA enabled */}
      {user.kind === "internal" && user.totpEnabled ? (
        <section className="mt-12 rounded-lg border border-burgundy/30 bg-burgundy/5 p-6">
          <h2 className="font-serif text-xl text-ink-900">
            2FA resetten
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-700">
            Wist alle 2FA-gegevens voor deze gebruiker. Ze worden direct
            uitgelogd op alle apparaten en moeten bij hun volgende login
            opnieuw door de setup-wizard (wachtwoord blijft, alleen 2FA wordt
            opnieuw ingesteld). Audit-trail bewaard.
          </p>
          {isSelfReset ? (
            <p className="mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <strong>Je reset je EIGEN 2FA.</strong> Je wordt direct uitgelogd
              en hebt een magic-link nodig om weer in te komen. Zorg dat je
              toegang hebt tot je e-mail.
            </p>
          ) : null}
          {targetIsOnlySuperAdmin ? (
            <p className="mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <strong>Let op:</strong> dit is de enige super_admin met 2FA aan.
              Als de re-enrollment mislukt, kun je het systeem niet meer in
              behalve via SQL.
            </p>
          ) : null}

          <form action={reset2FA} className="mt-5 space-y-3">
            <input type="hidden" name="targetUserId" value={user.id} />
            <label className="block">
              <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                Type ter bevestiging het e-mailadres in
              </span>
              <input
                type="email"
                name="confirmationEmail"
                required
                placeholder={user.email}
                autoComplete="off"
                className={`${fieldClass} max-w-md font-mono`}
              />
            </label>
            <button
              type="submit"
              className="rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
            >
              Reset 2FA
            </button>
          </form>
        </section>
      ) : null}

      {/* Rollen beheren — PR-PLAN. super_admin only (page is super_admin-gated). */}
      {user.kind === "internal" ? (
        <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
          <h2 className="font-serif text-xl text-ink-900">Rollen beheren</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-700">
            Bepaal wat deze medewerker mag. <strong>Planner</strong> = chefs, rooster/shifts, formulieren
            &amp; herinneringen. <strong>Owner</strong> = volledige business. <strong>Super admin</strong> =
            alles incl. systeembeheer.
          </p>
          <form action={manageRoles} className="mt-4 space-y-2">
            <input type="hidden" name="targetUserId" value={user.id} />
            {allRoles.map((r) => (
              <label key={r.key} className="flex items-center gap-2 text-sm text-ink-800">
                <input
                  type="checkbox"
                  name="roleKey"
                  value={r.key}
                  defaultChecked={currentRoleKeys.has(r.key)}
                  className="h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy"
                />
                {r.label} <span className="text-ink-400">({r.key})</span>
              </label>
            ))}
            <button
              type="submit"
              className="mt-2 rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
            >
              Rollen opslaan
            </button>
          </form>
        </section>
      ) : null}

      {/* Individuele rechten (per-user overrides) — C5. */}
      {user.kind === "internal" && (
        <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
          <h2 className="font-serif text-xl text-ink-900">Individuele rechten</h2>
          <p className="mt-2 text-sm text-ink-700">
            Verfijn per persoon bovenop de rol: <strong>toekennen</strong> geeft een extra recht,{" "}
            <strong>intrekken</strong> ontneemt het (ook als de rol het wél geeft). Standaard = volg de rol.
          </p>
          <form action={setOverride} className="mt-4">
            <input type="hidden" name="targetUserId" value={user.id} />
            <div className="divide-y divide-ink-100">
              {businessPerms.map((p) => {
                const cur = overrideMap.get(p.key) ?? "inherit";
                const active = targetEffective.has(p.key);
                return (
                  <div key={p.key} className="flex items-center justify-between gap-3 py-2">
                    <span className="text-sm text-ink-800">
                      {p.label} <span className="font-mono text-[10px] text-ink-400">{p.key}</span>
                      {active && (
                        <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-emerald-700">
                          actief
                        </span>
                      )}
                    </span>
                    <select
                      name={`effect_${p.key}`}
                      defaultValue={cur}
                      className={`${fieldClass} !w-auto`}
                    >
                      <option value="inherit">Standaard (rol)</option>
                      <option value="grant">Toekennen</option>
                      <option value="revoke">Intrekken</option>
                    </select>
                  </div>
                );
              })}
            </div>
            <button
              type="submit"
              className="mt-4 rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
            >
              Rechten opslaan
            </button>
          </form>
        </section>
      )}
    </div>
  );
}

function DetailCard({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded border border-ink-200 bg-white p-4">
      <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
        {label}
      </p>
      <p className="mt-1 text-sm text-ink-900">{children}</p>
    </div>
  );
}
