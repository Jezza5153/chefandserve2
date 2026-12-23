/**
 * /admin/system/users/new — invite a new internal staff member.
 *
 * PR-A. Super_admin only. Owners do not access /admin/system/users/* at all
 * in V1 (existing role gate at the middleware level).
 *
 * Form fields: name, email, role (owner / super_admin).
 * Server action calls inviteInternalStaff() — creates user + role link,
 * sends invite email. New user lands on /login → forced setup wizard
 * → operational dashboard.
 */

import { redirect } from "next/navigation";
import Link from "next/link";

import { AnswerNote } from "../../../business/AnswerNote";
import { TEAM_ANSWERS } from "../../../business/answers";
import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, fieldClass } from "@/components/forms/Fields";
import { recordAuditFromRequest } from "@/lib/audit";

import { isImpersonating } from "@/lib/domain/impersonation";
import { inviteInternalStaff, loginHolder } from "@/lib/domain/portal-invites";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { answerUrl, PORTAL_ANSWERS, shownAnswer } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

export const metadata = {
  title: "Nieuwe medewerker uitnodigen",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

const PATH = "/admin/system/users/new";

async function inviteStaff(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  // Server-side authority check (NOT just dropdown hiding).
  const session = await requirePermission("users", "invite", PATH);
  if (await isImpersonating()) return PORTAL_ANSWERS.viewing_as.text;

  const typed = typedFields(formData);
  const name = typed.required("name", "Volledige naam");
  const email = typed.required("email", "E-mailadres") && typed.email("email", "E-mailadres");
  const role = typed.choice("role", "Rol", ["owner", "super_admin"], true);
  if (!role && typed.text("role")) {
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "auth.invite_rejected",
      resource: "users",
      after: { reason: "invalid-role", role: typed.text("role").slice(0, 100) },
    }).catch(() => {});
  }
  const holder = email ? await loginHolder(email, await effectivePermissionKeys(session)) : null;
  if (holder) typed.refuse("E-mailadres", `dit is al de login van ${holder}.`);
  const problem = typed.problem();
  if (problem) return problem;

  const result = await inviteInternalStaff({ email: email!, name, role: role!, actingUserId: session.user.id });
  if (!result.ok) return result.error;
  redirect(answerUrl(PATH, TEAM_ANSWERS, result.emailSent ? "created" : "created_no_email"));
}

export default async function NewUserPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  await requirePermission("users", "read", "/admin/system/users/new");
  const params = await searchParams;

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6">
        <Link
          href="/admin/system/users"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Terug naar gebruikers
        </Link>
      </div>

      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        System · users
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Nodig een medewerker uit
      </h1>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700 md:text-base">
        Voeg een interne medewerker toe (super_admin of owner). Ze krijgen
        meteen een uitnodigingsmail. Bij hun eerste login worden ze
        verplicht door de wizard om een wachtwoord en 2FA in te stellen
        voordat ze het dashboard kunnen zien.
      </p>

      <AnswerNote answer={shownAnswer(TEAM_ANSWERS, params)} />

      <AnswerForm action={inviteStaff} className="mt-10 space-y-5">
        <label className="block">
          <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Volledige naam
          </span>
          <input
            type="text"
            name="name"
            required
            autoFocus
            placeholder="bijv. Maarten Hogeveen"
            className={fieldClass}
          />
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            E-mailadres
          </span>
          <input
            type="email"
            name="email"
            required
            autoComplete="off"
            placeholder="bijv. maarten@chefandserve.nl"
            className={fieldClass}
          />
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Rol
          </span>
          <select
            name="role"
            required
            defaultValue=""
            className={fieldClass}
          >
            <option value="" disabled>
              Kies een rol…
            </option>
            <option value="owner">Owner — operations toegang</option>
            <option value="super_admin">
              Super_admin — volledige toegang inclusief systeem-pagina&apos;s
            </option>
          </select>
          <p className="mt-2 text-xs text-ink-500">
            Owners zien chefs, klanten, shifts. Super_admins zien daarnaast
            ook errors, audit log, gebruikersbeheer en 2FA-resets.
          </p>
        </label>

        <div className="flex flex-wrap gap-3 pt-4">
          <button
            type="submit"
            className={btnClass}
          >
            Verstuur uitnodiging
          </button>
          <Link
            href="/admin/system/users"
            className="rounded-full border border-ink-200 bg-white px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 transition-colors hover:bg-bg-gray"
          >
            Annuleren
          </Link>
        </div>
      </AnswerForm>

      <p className="mt-10 text-xs leading-relaxed text-ink-500">
        De uitnodigingsmail bevat een link naar <code>/login</code>. Ze
        loggen in met hun e-mail, krijgen een eenmalige magic-link en
        worden dan door de setup-wizard geleid (wachtwoord + 2FA +
        recovery codes — ~90 seconden).
      </p>
    </div>
  );
}
