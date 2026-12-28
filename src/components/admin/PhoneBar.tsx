"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";

import { Icon } from "@/components/admin/icons";
import { currentItem, phoneTabs, type MenuGroup } from "@/components/admin/menu";
import { SidebarNav } from "@/components/admin/SidebarNav";
import { BottomSheet } from "@/components/BottomSheet";

const TAB = "flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 font-ui text-xs font-medium";

/**
 * The bar at the bottom of a phone: four pages and "Meer", which opens the full menu.
 * Its height is `--bottom-nav` in the layout.
 */
export function PhoneBar({ groups, closed, account }: { groups: MenuGroup[]; closed: string[]; account: ReactNode }) {
  const pathname = usePathname() ?? "";
  const menu = useRef<HTMLDialogElement>(null);
  const current = currentItem(groups, pathname);
  const tabs = phoneTabs(groups);
  // The back button changes the page under an open sheet.
  useEffect(() => menu.current?.close(), [pathname]);

  const color = (active: boolean) => (active ? "text-burgundy" : "text-ink-600");

  return (
    <>
      <nav
        aria-label="Snelmenu"
        className="fixed inset-x-0 bottom-0 z-40 flex border-t border-ink-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
      >
        {tabs.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={item !== current ? undefined : pathname === item.href ? "page" : "true"}
            className={`${TAB} ${color(item === current)}`}
          >
            <Icon name={item.icon} className="h-5 w-5 shrink-0" />
            <span className="max-w-full truncate">{item.label}</span>
          </Link>
        ))}
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => menu.current?.showModal()}
          className={`${TAB} ${color(current !== undefined && !tabs.includes(current))}`}
        >
          <Icon name="list" className="h-5 w-5 shrink-0" />
          Meer
        </button>
      </nav>

      <BottomSheet ref={menu} title="Menu">
        <SidebarNav groups={groups} closed={closed} />
        {account}
      </BottomSheet>
    </>
  );
}
