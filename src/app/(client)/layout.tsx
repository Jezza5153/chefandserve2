import type { Metadata } from "next";
import Link from "next/link";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";

import { SignOutLink } from "@/app/(admin)/_components/SignOutLink";
import { AssistantWidget } from "@/components/ai/AssistantWidget";
import { CallOffice } from "@/components/CallOffice";
import { ClientNav } from "@/components/client/ClientNav";
import { ConsentGate } from "@/components/ConsentGate";
import { ImpersonationBanner } from "@/components/admin/ImpersonationBanner";
import { NotificationBell } from "@/components/NotificationBell";
import { assistantReady } from "@/lib/ai/read-model/assistant-ready";
import { hasCurrentConsent, isConsentEnforced, recordConsent } from "@/lib/consent";
import { clientIdOf, hoursToSign } from "@/lib/domain/client-shifts";
import { env } from "@/lib/env";
import { requireAuth } from "@/lib/permissions";

export const metadata: Metadata = {
  title: { default: "Klantportaal", template: "%s · Chef & Serve" },
  robots: { index: false, follow: false },
};

/**
 * Client portal layout — for hotels/restaurants/catering managers.
 * Phase 6 shell: dashboard + upcoming bookings. Phase 6 polish adds
 * request flow + invoices + chef ratings.
 */
async function acceptClientConsent() {
  "use server";
  const session = await requireAuth();
  const h = await headers();
  await recordConsent({
    userId: session.user.id,
    kind: "client",
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? undefined,
    userAgent: h.get("user-agent") ?? undefined,
  });
  revalidatePath("/client");
}

export default async function ClientLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireAuth();
  const consented = await hasCurrentConsent({
    userId: session.user.id,
    kind: "client",
  });

  const showAssistant = await assistantReady(["client"]);

  const newMenu = env.CLIENT_PORTAL_NEW_ENABLED === "true";
  const clientId = newMenu ? await clientIdOf(session.user.id) : null;
  const toSign = clientId ? (await hoursToSign(clientId)).length : 0;

  /** The menu while CLIENT_PORTAL_NEW_ENABLED is off. */
  const nav = [
    { label: "Dashboard", href: "/client" },
    { label: "Mijn week", href: "/client/week" },
    { label: "Komende shifts", href: "/client/shifts" },
    { label: "Vaste shifts", href: "/client/templates" },
    { label: "Mijn aanvragen", href: "/client/requests" },
    { label: "Nieuwe aanvraag", href: "/client/request" },
    { label: "Facturen", href: "/client/invoices" },
    { label: "Agenda", href: "/client/calendar" },
    { label: "Meldingen", href: "/client/notifications" },
    { label: "Mijn profiel", href: "/client/profile" },
    { label: "Privacy", href: "/client/privacy" },
  ];

  return (
    // --bottom-nav: height of ClientNav's bottom bar. Whatever is fixed to the bottom starts above it.
    <div
      className={`flex min-h-screen flex-col bg-bg-gray ${
        newMenu ? "[--bottom-nav:calc(56px+env(safe-area-inset-bottom))] md:[--bottom-nav:0px]" : ""
      }`}
    >
      <ImpersonationBanner session={session} />
      <header className="border-b border-ink-200 bg-white">
        <div className="mx-auto max-w-4xl px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Link
              href="/client"
              className="font-serif text-xl tracking-[0.04em] text-ink-900"
            >
              Chef <span className="text-burgundy">&amp;</span> Serve
            </Link>
            <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-4">
              <NotificationBell
                userId={session.user.id}
                notificationsHref="/client/notifications"
              />
              <div className="min-w-0 break-words text-right">
                <p className="font-ui text-xs uppercase tracking-[0.2em] text-ink-500">
                  {session.user.name ?? session.user.email}
                </p>
                <SignOutLink />
              </div>
            </div>
          </div>
          {newMenu ? (
            <ClientNav toSign={toSign} />
          ) : (
            // Mobile: one swipeable row (no 3-row wrap on a phone); desktop: wraps.
            <nav className="mt-4 -mx-4 flex gap-1 overflow-x-auto px-4 pb-1 [-ms-overflow-style:none] [scrollbar-width:none] md:mx-0 md:flex-wrap md:px-0 md:pb-0 [&::-webkit-scrollbar]:hidden">
              {nav.map((n) => (
                <Link
                  key={n.href}
                  href={n.href}
                  className="shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] text-ink-700 hover:bg-burgundy/10 hover:text-burgundy"
                >
                  {n.label}
                </Link>
              ))}
            </nav>
          )}
        </div>
      </header>
      <main className="flex-1">
        {/* The last lines can be scrolled clear of the assistant's button, of the menu and of the bar of the
            onboarding. With large letters on a small phone a long word is wider than the screen: it breaks. */}
        <div className="mx-auto max-w-4xl break-words px-4 pb-[calc(6rem+var(--bottom-nav,env(safe-area-inset-bottom)))] pt-8">
          {children}
          <p className="mt-12 text-sm text-ink-700">
            Vragen of haast? <CallOffice />
          </p>
        </div>
      </main>

      {!consented ? (
        <ConsentGate
          enforce={isConsentEnforced()}
          privacyHref="/privacy-klant"
          acceptAction={acceptClientConsent}
        />
      ) : null}

      {showAssistant ? (
        <AssistantWidget
          layer="z-[44]"
          endpoint="/api/ai/portal/chat"
          subtitle="Jullie hulp"
          placeholder="Stel een vraag, bijvoorbeeld: “welke uren moet ik tekenen?” of “wie komt er deze week?”"
        />
      ) : null}
    </div>
  );
}
