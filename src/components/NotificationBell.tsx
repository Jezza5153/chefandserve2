/**
 * NotificationBell — PR-CHEF-9.
 *
 * The bell with the number of unread notifications, for the chef, klant and office layouts.
 */

import Link from "next/link";

import { getUnreadCount } from "@/lib/integrations";

/** Looks the number up itself. A layout that already has it uses `Bell`. */
export async function NotificationBell({
  userId,
  notificationsHref,
}: {
  userId: string;
  notificationsHref: string;
}) {
  return <Bell count={await getUnreadCount(userId)} href={notificationsHref} />;
}

export function Bell({ count, href }: { count: number; href: string }) {
  return (
    <Link
      href={href}
      aria-label={`Meldingen${count > 0 ? ` — ${count} ongelezen` : ""}`}
      // The negative margin keeps the bell in line; the tap target is larger than the picture.
      className="relative -mx-2 inline-flex h-11 w-11 shrink-0 items-center justify-center"
    >
      <span aria-hidden className="text-lg leading-none">🔔</span>
      {count > 0 ? (
        <span className="absolute left-1/2 top-0 inline-flex min-w-[20px] items-center justify-center rounded-full bg-burgundy px-1 py-1 font-ui text-xs font-medium leading-none text-white">
          {count > 99 ? "99+" : count}
        </span>
      ) : null}
    </Link>
  );
}
