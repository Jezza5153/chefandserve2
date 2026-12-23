"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef } from "react";

import { Icon, type IconName } from "@/components/admin/icons";

/** `count`: how many wait there for this person, and how that sounds: "2 wachten op je". */
export type TabItem = { label: string; href: string; icon: IconName; count?: { n: number; words: string } };

/**
 * The menu of a portal, phone first:
 *   - `< md`: a bar at the bottom with the first pages and "Meer", which opens a sheet with the rest.
 *     The bar is 56 px high plus the strip of the phone itself: the layout says so in `--bottom-nav`.
 *   - `md+`: a row of pills with every page.
 *
 * `home` is the first page: every other address starts with it. `bar={false}` is for a page with a
 * bar of its own at the bottom: on a phone it then has no menu.
 */
export function PhoneTabs({
  home,
  primary,
  more,
  words,
  bar = true,
}: {
  home: string;
  primary: TabItem[];
  more: TabItem[];
  words: { more: string; moreMenu: string; close: string };
  bar?: boolean;
}) {
  const pathname = usePathname();
  const menu = useRef<HTMLDialogElement>(null);
  const isActive = ({ href }: TabItem) => pathname === href || (href !== home && pathname.startsWith(`${href}/`));
  const current = (n: TabItem) => (isActive(n) ? ("page" as const) : undefined);
  const tab = "relative flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-center text-[11px] font-medium leading-tight";
  // With large letters a word is wider than its tab: it breaks, instead of lying over the next one.
  const label = (text: string) => <span className="-mx-1.5 hyphens-auto [overflow-wrap:anywhere]">{text}</span>;
  const color = (active: boolean, other: string) => (active ? "text-burgundy" : other);

  const pills = (
    <nav className="mt-4 hidden flex-wrap gap-1 md:flex">
      {[...primary, ...more].map((n) => (
        <Link
          key={n.href}
          href={n.href}
          aria-current={current(n)}
          className={`rounded-full px-3 py-1.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] ${
            isActive(n) ? "bg-burgundy/10 text-burgundy" : "text-ink-700 hover:bg-burgundy/10 hover:text-burgundy"
          }`}
        >
          {n.label}
          <Count of={n} className="ml-1.5" />
        </Link>
      ))}
    </nav>
  );
  if (!bar) return pills;
  return (
    <>
      {pills}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-ink-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        <div className="mx-auto flex max-w-3xl items-stretch">
          {primary.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={current(n)}
              className={`${tab} ${color(isActive(n), "text-ink-600")}`}
            >
              <Icon name={n.icon} className="h-5 w-5 shrink-0" />
              {label(n.label)}
              <Count of={n} className="absolute left-1/2 top-1 ml-1" />
            </Link>
          ))}
          <button
            type="button"
            onClick={() => menu.current?.showModal()}
            aria-haspopup="dialog"
            aria-label={words.moreMenu}
            className={`${tab} ${color(more.some(isActive), "text-ink-600")}`}
          >
            <Icon name="list" className="h-5 w-5 shrink-0" />
            {label(words.more)}
          </button>
        </div>
      </nav>

      {/* "Meer" bottom sheet. showModal() closes it on Escape, keeps the focus inside and
          gives it back to the button afterwards. */}
      <dialog
        ref={menu}
        aria-labelledby="more-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
        className="mx-0 mb-0 mt-auto w-full max-w-none rounded-t-2xl bg-white backdrop:bg-ink-900/40"
      >
        <div className="mx-auto flex max-h-[85dvh] max-w-3xl flex-col pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-center justify-between border-b border-ink-100 py-2 pl-4 pr-2">
            <h2 id="more-title" className="font-ui text-[11px] uppercase tracking-[0.2em] text-ink-600">
              {words.more}
            </h2>
            <button
              type="button"
              onClick={() => menu.current?.close()}
              className="min-h-[44px] px-3 text-sm font-medium text-burgundy"
            >
              {words.close} <span aria-hidden="true">✕</span>
            </button>
          </div>
          <div className="divide-y divide-ink-100 overflow-y-auto overscroll-contain px-4 pb-2">
            {more.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                aria-current={current(n)}
                onClick={() => menu.current?.close()}
                className={`flex min-h-[52px] items-center gap-3 text-sm ${color(isActive(n), "text-ink-800")}`}
              >
                <Icon name={n.icon} className="h-5 w-5" />
                {n.label}
                <Count of={n} />
              </Link>
            ))}
          </div>
        </div>
      </dialog>
    </>
  );
}

/** Nothing when nothing waits. */
function Count({ of: { count }, className = "" }: { of: TabItem; className?: string }) {
  if (!count?.n) return null;
  return (
    <span className={className}>
      <span aria-hidden="true" className="inline-block min-w-4 rounded-full bg-burgundy px-1 text-center text-[10px] font-bold leading-4 text-white">
        {count.n}
      </span>
      <span className="sr-only">, {count.words}</span>
    </span>
  );
}
