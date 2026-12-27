"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { Icon } from "@/components/admin/icons";
import { CLOSED_GROUPS_COOKIE, currentItem, findPages, type MenuGroup, type MenuItem } from "@/components/admin/menu";

/** Keeps which groups are closed for the next page, which the server draws. */
function remember(closed: string[]) {
  document.cookie = `${CLOSED_GROUPS_COOKIE}=${closed.join(".")}; path=/admin; max-age=31536000; samesite=lax`;
}

/** The arrow keys walk from the search box through the pages it found, and back. */
function walk(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("input, a")];
  const next = stops[stops.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/**
 * The full office menu with its search box: in the sidebar, and on a phone behind "Meer".
 * `groups` holds only what this person may open. `closed` comes from a cookie, so the server
 * already draws the menu the way it was left.
 */
export function SidebarNav({ groups, closed }: { groups: MenuGroup[]; closed: string[] }) {
  const current = currentItem(groups, usePathname() ?? "");
  const [closedGroups, setClosedGroups] = useState(closed);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const found = findPages(groups, query);
  const searching = query.trim() !== "";

  // The menu is longer than most screens: show where somebody is, also after a link on a page.
  useEffect(() => {
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [current?.href]);

  function toggle(key: string) {
    const next = closedGroups.includes(key) ? closedGroups.filter((other) => other !== key) : [...closedGroups, key];
    setClosedGroups(next);
    remember(next);
  }

  if (groups.length === 0) return <div className="flex-1" />;

  return (
    <nav aria-label="Menu" onKeyDown={searching ? walk : undefined} className="flex min-h-0 flex-1 flex-col">
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (searching) list.current?.querySelector("a")?.click();
        }}
        className="relative px-3 py-2"
      >
        <Icon name="search" className="pointer-events-none absolute left-6 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-600" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Zoek een pagina"
          placeholder="Zoek een pagina"
          autoComplete="off"
          // 16 px: with smaller letters an iPhone zooms in on the box.
          className="h-11 w-full rounded-lg border border-ink-500 bg-white pl-9 pr-2 text-base text-ink-900 placeholder:text-ink-600 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy md:text-sm"
        />
      </form>

      <p role="status" className={searching && found.length === 0 ? "px-6 py-3 text-sm text-ink-700" : "sr-only"}>
        {!searching
          ? ""
          : found.length === 0
            ? "Geen pagina gevonden. Probeer een ander woord."
            : found.length === 1
              ? "1 pagina gevonden"
              : `${found.length} pagina's gevonden`}
      </p>

      <div
        ref={list}
        onClick={(event) => {
          if ((event.target as Element).closest("a")) setQuery("");
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4"
      >
        {searching ? (
          <Items items={found} current={current} />
        ) : (
          groups.map((group) => {
            const open = !closedGroups.includes(group.key);
            const here = current !== undefined && group.items.includes(current);
            return (
              <div key={group.key}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(group.key)}
                  className={`flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-left font-ui text-xs font-medium uppercase tracking-[0.12em] hover:bg-bg-gray ${
                    here ? "text-burgundy" : "text-ink-600"
                  }`}
                >
                  <span>
                    {group.label}
                    {here ? <span className="sr-only"> (hier ben je nu)</span> : null}
                  </span>
                  <Icon name={open ? "chevron-up" : "chevron-down"} className="h-4 w-4 shrink-0" />
                </button>
                {open ? <Items items={group.items} current={current} /> : null}
              </div>
            );
          })
        )}
      </div>
    </nav>
  );
}

function Items({ items, current }: { items: MenuItem[]; current: MenuItem | undefined }) {
  const pathname = usePathname();
  return (
    <ul className="space-y-0.5">
      {items.map((item) => (
        <li key={item.href}>
          <Link
            href={item.href}
            aria-current={item !== current ? undefined : pathname === item.href ? "page" : "true"}
            className={`flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 font-ui text-sm ${
              item === current ? "bg-burgundy font-medium text-white" : "text-ink-700 hover:bg-bg-gray hover:text-burgundy"
            }`}
          >
            <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
            {item.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}
