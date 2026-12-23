"use client";

/** The text of a notification: opens the page it is about, and that counts as read. */
import Link from "next/link";
import type { ReactNode } from "react";

export function NotificationLink({
  id,
  href,
  markReadAction,
  children,
}: {
  id: string;
  href: string;
  /** Left out when it was read already. */
  markReadAction?: (formData: FormData) => Promise<void> | void;
  children: ReactNode;
}) {
  function markRead() {
    if (!markReadAction) return;
    const form = new FormData();
    form.set("notificationId", id);
    // Opening the page never waits for this, and still works when it fails.
    void Promise.resolve(markReadAction(form)).catch(() => undefined);
  }
  return (
    <Link href={href} onClick={markRead} className="block min-w-0 flex-1">
      {children}
    </Link>
  );
}
