/**
 * The button from a public page to the right form: pages for clients lead to the staff request,
 * pages for chefs to the chef sign-up. Near the top of a page, and in `ClosingCTA` at the end.
 */
import Link from "next/link";

import { site } from "@/lib/site";

const TARGET = {
  client: { href: site.intake.client, label: "Vraag personeel aan" },
  chef: { href: site.intake.chef, label: "Aanmelden als chef" },
} as const;

export type Audience = keyof typeof TARGET;

export function IntakeButton({ to = "client", light }: { to?: Audience; light?: boolean }) {
  // `!`: inside running text the page style would turn the letters burgundy on burgundy.
  const colours = light ? "bg-white !text-ink-900 hover:bg-cream" : "bg-burgundy !text-white hover:bg-burgundy-900";
  return (
    <Link
      href={TARGET[to].href}
      className={`inline-block rounded-full px-6 py-3 font-ui text-xs font-medium uppercase tracking-[0.18em] transition-colors hover:!no-underline ${colours}`}
    >
      {TARGET[to].label}
    </Link>
  );
}
