"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef } from "react";

import { Icon, type IconName } from "@/components/admin/icons";
import { useT } from "@/lib/i18n/LocaleProvider";
import type { Dict } from "@/lib/i18n/get-dict";

/**
 * Chef portal nav — phone-first. Chefs view this on their phone, so:
 *   - `< md`: a sticky bottom tab bar (4 primary tabs + "Meer" sheet), ≥44px
 *     tap targets, safe-area padded.
 *   - `md+`: the familiar top pill row (all destinations).
 * One client component renders both; the bottom bar uses `fixed` so it escapes
 * the header flow. Active state via usePathname. Labels come from the active
 * locale (CHEF-PR11) via useT(); hrefs/icons stay language-independent.
 */
type NavItem = { label: string; href: string; icon: IconName };

const PRIMARY = (t: Dict): NavItem[] => [
  // CHEF-PR0: 5-tab "shift command app" IA — Vandaag · Open · Beschikbaar · Geld · Profiel.
  { label: t.nav.today, href: "/chef", icon: "dashboard" },
  { label: t.nav.open, href: "/chef/open", icon: "plus-circle" },
  { label: t.nav.available, href: "/chef/availability", icon: "calendar" },
  { label: t.nav.money, href: "/chef/earnings", icon: "wallet" },
  { label: t.nav.profile, href: "/chef/profile", icon: "user-round" },
];

const MORE = (t: Dict): NavItem[] => [
  { label: t.nav.myShifts, href: "/chef/shifts", icon: "calendar-days" },
  { label: t.nav.hours, href: "/chef/hours", icon: "clock" },
  { label: t.nav.moneyExplained, href: "/chef/money", icon: "wallet" },
  { label: t.nav.expenses, href: "/chef/declaraties", icon: "banknote" },
  { label: t.nav.invoices, href: "/chef/facturen", icon: "wallet" },
  { label: t.nav.myDocuments, href: "/chef/documenten", icon: "inbox" },
  { label: t.nav.notifications, href: "/chef/notifications", icon: "bell" },
  { label: t.nav.board, href: "/chef/board", icon: "message" },
  { label: t.nav.calendarFeed, href: "/chef/calendar", icon: "calendar-days" },
  { label: t.nav.onboarding, href: "/chef/onboarding", icon: "check-circle" },
  { label: t.nav.privacy, href: "/chef/privacy", icon: "shield-check" },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/chef") return pathname === "/chef";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function ChefNav() {
  const pathname = usePathname();
  const t = useT();
  const menu = useRef<HTMLDialogElement>(null);
  const primary = PRIMARY(t);
  const more = MORE(t);
  const all = [...primary, ...more];
  const moreActive = more.some((n) => isActive(pathname, n.href));

  return (
    <>
      {/* Desktop: top pill row */}
      <nav className="mt-4 hidden flex-wrap gap-1 md:flex">
        {all.map((n) => {
          const active = isActive(pathname, n.href);
          return (
            <Link
              key={n.href}
              href={n.href}
              className={`rounded-full px-3 py-1.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] ${
                active
                  ? "bg-burgundy/10 text-burgundy"
                  : "text-ink-700 hover:bg-burgundy/10 hover:text-burgundy"
              }`}
            >
              {n.label}
            </Link>
          );
        })}
      </nav>

      {/* Mobile: sticky bottom tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-ink-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        <div className="mx-auto flex max-w-3xl items-stretch">
          {primary.map((n) => {
            const active = isActive(pathname, n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                  active ? "text-burgundy" : "text-ink-600"
                }`}
              >
                <Icon name={n.icon} className="h-5 w-5" />
                {n.label}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => menu.current?.showModal()}
            aria-haspopup="dialog"
            aria-label={t.common.moreMenu}
            className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              moreActive ? "text-burgundy" : "text-ink-600"
            }`}
          >
            <Icon name="list" className="h-5 w-5" />
            {t.common.more}
          </button>
        </div>
      </nav>

      {/* "Meer" bottom sheet. showModal() closes it on Escape, keeps the focus inside and
          gives it back to the button afterwards. */}
      <dialog
        ref={menu}
        aria-labelledby="chef-more-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
        className="mx-0 mb-0 mt-auto w-full max-w-none rounded-t-2xl bg-white backdrop:bg-ink-900/40"
      >
        <div className="mx-auto flex max-h-[85dvh] max-w-3xl flex-col pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-center justify-between border-b border-ink-100 py-2 pl-4 pr-2">
            <h2 id="chef-more-title" className="font-ui text-[11px] uppercase tracking-[0.2em] text-ink-600">
              {t.common.more}
            </h2>
            <button
              type="button"
              onClick={() => menu.current?.close()}
              className="min-h-[44px] px-3 text-sm font-medium text-burgundy"
            >
              {t.common.close} <span aria-hidden="true">✕</span>
            </button>
          </div>
          <div className="divide-y divide-ink-100 overflow-y-auto overscroll-contain px-4 pb-2">
            {more.map((n) => {
              const active = isActive(pathname, n.href);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  onClick={() => menu.current?.close()}
                  className={`flex min-h-[52px] items-center gap-3 text-sm ${
                    active ? "text-burgundy" : "text-ink-800"
                  }`}
                >
                  <Icon name={n.icon} className="h-5 w-5" />
                  {n.label}
                </Link>
              );
            })}
          </div>
        </div>
      </dialog>
    </>
  );
}
