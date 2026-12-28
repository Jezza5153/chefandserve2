import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";

import { ImpersonationBanner } from "@/components/admin/ImpersonationBanner";
import { AssistantWidget } from "@/components/ai/AssistantWidget";
import { CLOSED_GROUPS_COOKIE, menuFor } from "@/components/admin/menu";
import { PhoneBar } from "@/components/admin/PhoneBar";
import { SidebarNav } from "@/components/admin/SidebarNav";
import { Bell } from "@/components/NotificationBell";
import { assistantReady } from "@/lib/ai/read-model/assistant-ready";
import { setupComplete } from "@/lib/auth-guard";
import { getUnreadCount } from "@/lib/integrations";
import { effectivePermissionKeys, requireAuth } from "@/lib/permissions";
import { site } from "@/lib/site";

import { SignOutLink } from "./_components/SignOutLink";

export const metadata: Metadata = {
  title: {
    default: "Admin",
    template: `%s · ${site.name} Admin`,
  },
  robots: { index: false, follow: false },
};

/**
 * Admin shell. Requires auth. The menu shows the pages this person has the right for.
 *
 * Middleware already redirects unauthed users to /login — this is a
 * second-layer defense in case middleware misses an edge case.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireAuth();
  const roleLabel = session.user.roles.includes("owner")
    ? "Eigenaar"
    : session.user.roles.includes("super_admin")
      ? "Beheerder"
      : session.user.roles.includes("planner")
        ? "Planner"
        : session.user.roles.join(", ");

  // Side by side with the question about the assistant: none needs the answer of another.
  const shell = Promise.all([effectivePermissionKeys(session), getUnreadCount(session.user.id), cookies()]);
  shell.catch(() => undefined); // It is awaited below, and thrown there.

  // The floating assistant is on every office page for whoever AI_AUDIENCE names.
  const showAssistant = await assistantReady();

  const [held, unread, jar] = await shell;
  // Before the password and 2FA are set, every page sends a new colleague back to the setup.
  const rights = session.user.impersonator || setupComplete(session.user) ? held : new Set<string>();
  const groups = menuFor(rights);
  const closed = jar.get(CLOSED_GROUPS_COOKIE)?.value.split(".") ?? [];

  const account = (
    <div className="flex items-center justify-between gap-4 border-t border-ink-200 px-6 py-2 md:block">
      <div className="min-w-0">
        <p className="truncate text-sm text-ink-900">{session.user.name ?? session.user.email}</p>
        <p className="font-ui text-xs text-ink-600">{roleLabel}</p>
      </div>
      <div className="shrink-0 [&_button]:min-h-11 [&_button]:text-xs">
        <SignOutLink />
      </div>
    </div>
  );

  return (
    // --bottom-nav: height of PhoneBar. Whatever is fixed to the bottom starts above it.
    <div className="min-h-screen bg-bg-gray [--bottom-nav:calc(57px+env(safe-area-inset-bottom))] md:flex md:[--bottom-nav:0px]">
      <a
        href="#inhoud"
        className="sr-only z-50 bg-white font-ui text-sm font-medium text-burgundy focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:px-5 focus:py-3 focus:shadow-lg"
      >
        Naar de inhoud
      </a>

      {/* On a phone the strip at the top; on a wide screen the sidebar. One logo and one bell for both. */}
      <header className="border-b border-ink-200 bg-white md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:shrink-0 md:flex-col md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-6 py-1.5 md:pb-1 md:pt-4">
          <Link
            href="/admin"
            className="flex min-h-11 items-center font-serif text-lg uppercase leading-none tracking-wide text-burgundy"
          >
            Chef&nbsp;&amp;&nbsp;Serve
          </Link>
          {rights.has("notifications.read") && <Bell count={unread} href="/admin/notifications" />}
        </div>
        <div className="hidden min-h-0 flex-1 flex-col md:flex">
          <SidebarNav groups={groups} closed={closed} />
          {account}
        </div>
      </header>

      <div className="min-w-0 flex-1">
        <ImpersonationBanner session={session} />
        <main id="inhoud" tabIndex={-1} className="overflow-x-auto focus:outline-none">
          <div
            className={`px-6 pt-10 md:px-10 md:pt-12 ${
              showAssistant ? "pb-[calc(6rem+var(--bottom-nav))]" : "pb-[calc(3rem+var(--bottom-nav))]"
            }`}
          >
            {children}
          </div>
        </main>
      </div>

      <PhoneBar groups={groups} closed={closed} account={account} />

      {showAssistant && <AssistantWidget />}
    </div>
  );
}
