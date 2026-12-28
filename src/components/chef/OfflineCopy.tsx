"use client";

import { useEffect, useState } from "react";

import { forgetKeptPages } from "@/lib/kept-pages";

/**
 * On the page of a shift: asks public/sw.js to keep it on this phone, and says so when the
 * connection is gone while the page is open. `seenAt` changes with every version of the page, so
 * the copy is always the last one the chef saw.
 */
export function OfflineCopy({
  placementId,
  userId,
  seenAt,
  notice,
}: {
  placementId: string;
  userId: string;
  seenAt: string;
  notice: string;
}) {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.ready.then((worker) =>
      worker.active?.postMessage({ keep: `/chef/shifts/${placementId}`, user: userId }),
    );
  }, [placementId, userId, seenAt]);

  useEffect(() => {
    const look = () => setOffline(!navigator.onLine);
    look();
    window.addEventListener("online", look);
    window.addEventListener("offline", look);
    return () => {
      window.removeEventListener("online", look);
      window.removeEventListener("offline", look);
    };
  }, []);

  return offline ? <OfflineNotice>{notice}</OfflineNotice> : null;
}

export function OfflineNotice({ children }: { children: string }) {
  return (
    <p role="status" className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-ink-900">
      {children}
    </p>
  );
}

/** Takes the pages of everybody except this user off the phone. On the login page: of everybody. */
export function ForgetKeptPages({ exceptUserId }: { exceptUserId?: string }) {
  useEffect(() => {
    void forgetKeptPages(exceptUserId).catch(() => undefined);
  }, [exceptUserId]);
  return null;
}
