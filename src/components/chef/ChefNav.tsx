"use client";

import { PhoneTabs, type TabItem } from "@/components/PhoneTabs";
import { useT } from "@/lib/i18n/LocaleProvider";
import type { Dict } from "@/lib/i18n/get-dict";

/** The menu of the chef portal, in the language of the chef. */
const PRIMARY = (t: Dict): TabItem[] => [
  // CHEF-PR0: 5-tab "shift command app" IA — Vandaag · Open · Beschikbaar · Geld · Profiel.
  { label: t.nav.today, href: "/chef", icon: "dashboard" },
  { label: t.nav.open, href: "/chef/open", icon: "plus-circle" },
  { label: t.nav.available, href: "/chef/availability", icon: "calendar" },
  { label: t.nav.money, href: "/chef/earnings", icon: "wallet" },
  { label: t.nav.profile, href: "/chef/profile", icon: "user-round" },
];

const MORE = (t: Dict): TabItem[] => [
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

export function ChefNav() {
  const t = useT();
  return <PhoneTabs home="/chef" primary={PRIMARY(t)} more={MORE(t)} words={t.common} />;
}
