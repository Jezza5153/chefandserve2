"use client";

import { usePathname } from "next/navigation";

import { PhoneTabs, type TabItem } from "@/components/PhoneTabs";

const MORE: TabItem[] = [
  { label: "Nieuwe aanvraag", href: "/client/request", icon: "plus-circle" },
  { label: "Mijn week", href: "/client/week", icon: "calendar" },
  { label: "Vaste shifts", href: "/client/templates", icon: "refresh-cw" },
  { label: "Facturen", href: "/client/invoices", icon: "wallet" },
  { label: "Agenda", href: "/client/calendar", icon: "calendar-days" },
  { label: "Meldingen", href: "/client/notifications", icon: "bell" },
  { label: "Mijn profiel", href: "/client/profile", icon: "user-round" },
  { label: "Privacy", href: "/client/privacy", icon: "shield-check" },
];

/** The menu of the client portal. `toSign`: how many hours wait for a signature. */
export function ClientNav({ toSign }: { toSign: number }) {
  const primary: TabItem[] = [
    { label: "Vandaag", href: "/client", icon: "dashboard" },
    {
      label: "Uren tekenen",
      href: "/client/hours",
      icon: "clock",
      count: { n: toSign, words: toSign === 1 ? "1 wacht op je" : `${toSign} wachten op je` },
    },
    { label: "Shifts", href: "/client/shifts", icon: "calendar-days" },
    { label: "Aanvragen", href: "/client/requests", icon: "inbox" },
  ];
  return (
    <PhoneTabs
      home="/client"
      primary={primary}
      more={MORE}
      // The onboarding has a bar of its own there, with the button to send it.
      bar={usePathname() !== "/client/onboarding"}
      words={{ more: "Meer", moreMenu: "Meer menu", close: "Sluiten" }}
    />
  );
}
