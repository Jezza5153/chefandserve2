/**
 * Impersonation banner (Phase B) — always visible while a super_admin is
 * viewing AS another user. Reads the EFFECTIVE session's `impersonator` marker
 * (set by `applyImpersonation`). The Stop button is a native form POST to
 * `/api/impersonate/stop`, which works regardless of the effective role.
 *
 * Broad write-impersonation is live: actions ARE allowed and audited as the
 * real super_admin; only genuinely destructive / irreversible ops are blocked.
 */

import type { Session } from "next-auth";

export function ImpersonationBanner({
  session,
}: {
  session: Session;
}) {
  const imp = session.user.impersonator;
  if (!imp) return null;

  const roleLabel =
    session.user.kind === "chef"
      ? "Chef"
      : session.user.kind === "client"
        ? "Klant"
        : "Team";

  return (
    <div className="sticky top-0 z-50 flex items-center justify-between gap-3 bg-burgundy px-4 py-1 text-white">
      <p className="font-ui text-xs">
        <span className="font-semibold uppercase tracking-[0.12em]">Bekijk als</span>{" "}
        — je kijkt en werkt als{" "}
        <span className="font-semibold">{session.user.name ?? session.user.email}</span>{" "}
        ({roleLabel}).{" "}
        {/* The bar stays in view while scrolling: keep it low on a phone. */}
        <span className="max-sm:hidden">
          Alles wat je doet wordt vastgelegd op jouw naam. Onomkeerbare acties zijn geblokkeerd.
        </span>
      </p>
      <form method="POST" action="/api/impersonate/stop">
        <button
          type="submit"
          className="min-h-11 rounded-full bg-white/15 px-4 font-ui text-xs font-medium uppercase tracking-[0.12em] text-white hover:bg-white/25"
        >
          Stop
        </button>
      </form>
    </div>
  );
}
