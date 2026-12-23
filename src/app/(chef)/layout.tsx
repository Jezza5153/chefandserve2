import type { Metadata, Viewport } from "next";
import Link from "next/link";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";

import { SignOutLink } from "@/app/(admin)/_components/SignOutLink";
import { AssistantWidget } from "@/components/ai/AssistantWidget";
import { CallOffice } from "@/components/CallOffice";
import { ChefNav } from "@/components/chef/ChefNav";
import { InstallPrompt } from "@/components/chef/InstallPrompt";
import { LanguageToggle } from "@/components/chef/LanguageToggle";
import { ForgetKeptPages } from "@/components/chef/OfflineCopy";
import { PwaRegistrar } from "@/components/chef/PwaRegistrar";
import { ConsentGate } from "@/components/ConsentGate";
import { ImpersonationBanner } from "@/components/admin/ImpersonationBanner";
import { NotificationBell } from "@/components/NotificationBell";
import { assistantReady } from "@/lib/ai/read-model/assistant-ready";
import { hasCurrentConsent, isConsentEnforced, recordConsent } from "@/lib/consent";
import { getI18n, i18nEnabled } from "@/lib/i18n/server";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import { requireAuth } from "@/lib/permissions";

export const metadata: Metadata = {
  title: { default: "Chef portal", template: "%s · Chef & Serve" },
  robots: { index: false, follow: false },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Chef & Serve" },
};

export const viewport: Viewport = { themeColor: "#801B2B" };

/**
 * Chef portal layout — mobile-first. Chefs view this on their phone.
 * Simple top nav (no sidebar). Bottom-pinned account section.
 */
async function acceptChefConsent() {
  "use server";
  const session = await requireAuth();
  const h = await headers();
  await recordConsent({
    userId: session.user.id,
    kind: "chef",
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? undefined,
    userAgent: h.get("user-agent") ?? undefined,
  });
  revalidatePath("/chef");
}

export default async function ChefLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireAuth();
  const consented = await hasCurrentConsent({
    userId: session.user.id,
    kind: "chef",
  });
  const { locale, dict: t } = await getI18n();
  const showLanguageToggle = i18nEnabled();
  const showAssistant =
    (consented || !isConsentEnforced()) && (await assistantReady(["chef"]));

  return (
    <LocaleProvider locale={locale}>
    {/* --bottom-nav: height of ChefNav's bottom bar. Whatever is fixed to the bottom starts above it. */}
    <div className="flex min-h-screen flex-col bg-bg-gray [--bottom-nav:calc(56px+env(safe-area-inset-bottom))] md:[--bottom-nav:0px]">
      <ImpersonationBanner session={session} />
      <header className="border-b border-ink-200 bg-white">
        <div className="mx-auto max-w-3xl px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Link
              href="/chef"
              className="font-serif text-xl tracking-[0.04em] text-ink-900"
            >
              Chef <span className="text-burgundy">&amp;</span> Serve
            </Link>
            <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-4">
              {showLanguageToggle ? <LanguageToggle /> : null}
              <NotificationBell
                userId={session.user.id}
                notificationsHref="/chef/notifications"
              />
              <div className="min-w-0 break-words text-right">
                <p className="font-ui text-xs uppercase tracking-[0.2em] text-ink-500">
                  {session.user.name ?? session.user.email}
                </p>
                <SignOutLink locale={locale} />
              </div>
            </div>
          </div>
          <ChefNav />
        </div>
      </header>

      <main className="flex-1">
        {/* pb-24 on mobile clears the fixed bottom tab bar; normal on md+. With large letters on a
            small phone a long word is wider than the screen: it breaks. */}
        <div className="mx-auto max-w-3xl break-words px-4 pb-24 pt-8 md:pb-8">
          {children}
          <p className="mt-10 border-t border-ink-200 pt-4 text-sm text-ink-700">
            {t.common.questions} <CallOffice locale={locale} />
          </p>
        </div>
      </main>

      {!consented ? (
        <ConsentGate
          enforce={isConsentEnforced()}
          privacyHref="/privacy-chef"
          acceptAction={acceptChefConsent}
        />
      ) : null}

      {/* Off unless AI_AUDIENCE names chefs. Chefs get AI help indirectly: CV-driven profile
          suggestions and completeness nudges. */}
      {showAssistant ? (
        <AssistantWidget
          layer="z-[44]"
          endpoint="/api/ai/portal/chat"
          subtitle="Je hulp"
          placeholder="Stel een vraag, bijvoorbeeld: “wanneer werk ik?” of “welke uren moet ik nog invullen?”"
        />
      ) : null}

      {/* Nothing is kept for somebody who looks along as this chef. */}
      <ForgetKeptPages exceptUserId={session.user.impersonator ? undefined : session.user.id} />
      <PwaRegistrar />
      <InstallPrompt />
    </div>
    </LocaleProvider>
  );
}
