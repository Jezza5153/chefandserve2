/**
 * /admin/account/2fa — status of your two-factor authentication.
 *
 * Whoever gets here has it switched on: `requirePermission` sends everybody else
 * to the setup, which is the only place to enroll.
 *
 * Access: super_admin + owner (any "internal" user). The requireRole helper
 * lets super_admin through the owner gate.
 */

import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { formatDutchStamp } from "@/lib/dutch-time";
import { requirePermission } from "@/lib/permissions";
import { countUnused } from "@/lib/recovery-codes";

export const metadata = { title: "2FA — Twee-factor authenticatie" };
export const dynamic = "force-dynamic";

export default async function TwoFAPage() {
  const session = await requirePermission("account", "settings");

  const [userRow] = await db
    .select({
      totpEnabled: users.totpEnabled,
      totpEnrolledAt: users.totpEnrolledAt,
    })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);

  if (!userRow?.totpEnabled) redirect("/admin/account/setup");

  const codesLeft = await countUnused(session.user.id);
  return (
    <div className="mx-auto max-w-2xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Account · 2FA
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Twee-factor authenticatie is actief
      </h1>
      <p className="mt-4 text-sm leading-relaxed text-ink-700 md:text-base">
        Bij het inloggen vraagt het systeem om een code uit je authenticator-app.
      </p>

      <div className="mt-10 rounded-lg border border-ink-200 bg-white p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">
              Geactiveerd op
            </p>
            <p className="mt-1 text-sm text-ink-900">
              {userRow.totpEnrolledAt
                ? formatDutchStamp(userRow.totpEnrolledAt)
                : "—"}
            </p>
          </div>
          <div>
            <p className="font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">
              Recovery codes resterend
            </p>
            <p className="mt-1 text-sm text-ink-900">{codesLeft} van 8</p>
          </div>
        </div>
      </div>

      <p className="mt-10 text-xs text-ink-500">
        Nieuwe telefoon of een andere app? Zet 2FA eerst uit via{" "}
        <a
          href="/admin/account/2fa/disable"
          className="text-burgundy hover:underline"
        >
          de disable-pagina
        </a>{" "}
        met je huidige code of een recovery code. Daarna stel je het meteen
        opnieuw in.
      </p>
    </div>
  );
}
