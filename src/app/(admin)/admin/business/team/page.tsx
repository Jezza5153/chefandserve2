/**
 * /admin/business/team — owner-facing employee management (PR-RBAC C6).
 *
 * Owners (+ super_admin) create staff and set what they can do. Distinct from
 * the super_admin /admin/system/users (which is system user administration).
 * The escalation guards in manage.ts confine owners to business perms.
 */

import { asc, eq, ne } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, fieldClass } from "@/components/forms/Fields";
import { Column, DataTable } from "@/components/ui/DataTable";
import { StatusBadge, StatusTone } from "@/components/ui/StatusBadge";
import { db } from "@/lib/db/client";
import { roles, userRoles, users } from "@/lib/db/schema";
import { isImpersonating } from "@/lib/domain/impersonation";
import { loginHolder } from "@/lib/domain/portal-invites";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { ACCOUNT_STATUS, answerUrl, PORTAL_ANSWERS, shownAnswer } from "@/lib/portal-answers";
import { createEmployee } from "@/lib/rbac/manage";
import { typedFields } from "@/lib/typed-fields";

import { AnswerNote } from "../AnswerNote";
import { TEAM_ANSWERS } from "../answers";

/** Local employee status → canonical badge tone. */
const STATUS_TONE: Record<string, StatusTone> = {
  active: "green",
  invited: "amber",
};

export const metadata = { title: "Team", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  await requirePermission("team", "read");
  const sp = await searchParams;

  const internal = await db
    .select({ id: users.id, name: users.name, email: users.email, status: users.status })
    .from(users)
    .where(eq(users.kind, "internal"))
    .orderBy(asc(users.name));

  const roleRows = await db
    .select({ userId: userRoles.userId, label: roles.label })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId));
  const rolesByUser = new Map<string, string[]>();
  for (const r of roleRows) {
    if (!rolesByUser.has(r.userId)) rolesByUser.set(r.userId, []);
    rolesByUser.get(r.userId)!.push(r.label);
  }

  // assignable roles for the create form — exclude super_admin (system).
  const assignable = await db
    .select({ key: roles.key, label: roles.label })
    .from(roles)
    .where(ne(roles.key, "super_admin"))
    .orderBy(asc(roles.key));

  async function addEmployee(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("team", "manage", "/admin/business/team");
    if (await isImpersonating()) return PORTAL_ANSWERS.viewing_as.text;
    const typed = typedFields(formData);
    const name = typed.required("name", "Volledige naam");
    const email = typed.required("email", "E-mailadres") && typed.email("email", "E-mailadres");
    const roleKey = typed.required("roleKey", "Rol");
    const holder = email ? await loginHolder(email, await effectivePermissionKeys(session)) : null;
    if (holder) typed.refuse("E-mailadres", `dit is al de login van ${holder}.`);
    const problem = typed.problem();
    if (problem) return problem;

    const res = await createEmployee({ session, email: email!, name, roleKey });
    // A refusal by the rights check is a code ("role_exceeds_actor:.."), any other one is a sentence.
    if (!res.ok) return /^[a-z_]+:/.test(res.error) ? "Rol: deze rol kan meer dan jij zelf mag. Kies een andere, of vraag de beheerder." : res.error;
    redirect(answerUrl("/admin/business/team", TEAM_ANSWERS, res.emailSent ? "created" : "created_no_email"));
  }

  type EmployeeRow = (typeof internal)[number];
  const teamColumns: Column<EmployeeRow>[] = [
    {
      key: "name",
      header: "Naam",
      cell: (u) => (
        <>
          <p className="font-medium text-ink-900">{u.name}</p>
          <p className="text-xs text-ink-500">{u.email}</p>
        </>
      ),
    },
    {
      key: "roles",
      header: "Rollen",
      cell: (u) =>
        (rolesByUser.get(u.id) ?? []).join(", ") || <span className="text-ink-400">—</span>,
    },
    {
      key: "status",
      header: "Status",
      cell: (u) => <StatusBadge tone={STATUS_TONE[u.status] ?? "gray"} label={ACCOUNT_STATUS[u.status]} />,
    },
    {
      key: "actions",
      header: "",
      align: "right",
      cell: (u) => (
        <Link href={`/admin/business/team/${u.id}`} className="font-ui text-[12px] font-medium text-burgundy hover:underline">
          Beheren →
        </Link>
      ),
    },
  ];

  return (
    <div className="mx-auto max-w-3xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Bedrijf</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Team</h1>
      <p className="mt-2 text-sm text-ink-500">
        Beheer je medewerkers en wat ze mogen. Nieuwe medewerkers krijgen een uitnodiging per e-mail.
      </p>

      <AnswerNote answer={shownAnswer(TEAM_ANSWERS, sp)} />

      {/* create employee — role is asked each time (no default) */}
      <details className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <summary className="cursor-pointer font-ui text-[12px] font-medium text-burgundy">+ Nieuwe medewerker</summary>
        <AnswerForm action={addEmployee} className="mt-4 grid gap-3 sm:grid-cols-2">
          <input name="name" placeholder="Volledige naam" aria-label="Volledige naam" required className={fieldClass} />
          <input name="email" type="email" placeholder="E-mailadres" aria-label="E-mailadres" required className={fieldClass} />
          <select name="roleKey" aria-label="Rol" required defaultValue="" className={fieldClass}>
            <option value="" disabled>
              Kies een rol…
            </option>
            {assignable.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
          <button type="submit" className={btnClass}>
            Uitnodigen
          </button>
        </AnswerForm>
      </details>

      {/* employee list */}
      <DataTable
        className="mt-6"
        columns={teamColumns}
        rows={internal}
        getRowKey={(u) => u.id}
      />
    </div>
  );
}
