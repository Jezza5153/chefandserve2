/**
 * Disable 2FA — requires a valid current factor.
 *
 * Either:
 *   - the current 6-digit TOTP code, OR
 *   - a recovery code
 *
 * On success: wipe totp_secret_encrypted + recovery codes, set
 * totp_enabled=false, audit, and on to the setup, because nothing else is open
 * without 2FA.
 */

import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import { users } from "@/lib/db/schema";
import { goTo } from "@/lib/go-to";
import { disableAuthenticator } from "@/lib/own-credentials";
import { requirePermission } from "@/lib/permissions";

export const metadata = { title: "2FA uitschakelen" };
export const dynamic = "force-dynamic";

async function disable2FA(formData: FormData) {
  "use server";
  const session = await requirePermission("account", "settings");
  const raw = String(formData.get("factor") ?? "").trim();

  if (!raw) {
    goTo("/admin/account/2fa/disable?error=missing-factor");
  }

  const off = await disableAuthenticator(session.user, raw);
  if (!off.ok) {
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "auth.totp_disable_rejected",
      resource: "users",
      resourceId: session.user.id,
      after: { reason: off.error },
    })
      .catch(() => {});
    goTo(`/admin/account/2fa/disable?error=${off.error}`);
  }

  await recordAuditFromRequest({
    userId: session.user.id,
    action: "auth.totp_disabled",
    resource: "users",
    resourceId: session.user.id,
    after: { factorType: off.factorType },
  });

  goTo("/admin/account/setup");
}

export default async function Disable2FAPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await requirePermission("account", "settings");
  const params = await searchParams;

  const [u] = await db
    .select({ totpEnabled: users.totpEnabled })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);

  if (!u?.totpEnabled) {
    redirect("/admin/account/2fa");
  }

  const errorMsg =
    params.error === "wrong-code"
      ? "Code niet herkend. Probeer je huidige 6-cijferige code of een recovery code."
      : params.error === "missing-factor"
        ? "Vul je code in."
        : params.error === "too-many"
          ? "Te vaak een verkeerde code. Wacht vijf minuten en probeer het opnieuw."
          : params.error === "viewing-as"
            ? "Je bekijkt het portaal als iemand anders. Alleen die persoon kan 2FA uitschakelen."
            : null;

  return (
    <div className="mx-auto max-w-2xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Account · 2FA uitschakelen
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Weet je het zeker?
      </h1>
      <p className="mt-4 text-sm leading-relaxed text-ink-700 md:text-base">
        Doe dit als je een nieuwe telefoon of een andere authenticator-app
        gaat gebruiken. Daarna stel je 2FA meteen opnieuw in: zonder 2FA kun
        je de rest van het systeem niet openen.
      </p>

      <form action={disable2FA} className="mt-10 space-y-4">
        <label className="block">
          <span className="mb-2 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Huidige 2FA-code of recovery code
          </span>
          <input
            type="text"
            name="factor"
            placeholder="123456 of ABCD-EFGH-IJKL"
            required
            autoFocus
            autoComplete="one-time-code"
            className="w-full max-w-md rounded border border-ink-200 bg-white px-4 py-3 font-mono text-base tracking-wider text-ink-900 placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
          />
        </label>

        {errorMsg ? (
          <p className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
            {errorMsg}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3 pt-4">
          <button
            type="submit"
            className="rounded-full bg-burgundy px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
          >
            2FA uitschakelen
          </button>
          <a
            href="/admin/account/2fa"
            className="rounded-full border border-ink-200 bg-white px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 transition-colors hover:bg-bg-gray"
          >
            Annuleren
          </a>
        </div>
      </form>
    </div>
  );
}
