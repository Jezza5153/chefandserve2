"use client";

import { useEffect } from "react";

import { keepOnlyPages } from "@/lib/kept-pages";

/**
 * On the first page: a shift that was cancelled, or that somebody else does now, leaves the phone too.
 * Its copy holds who to ask for and where to report.
 */
export function KeepOnlyCopies({ placementIds }: { placementIds: string[] }) {
  const paths = placementIds.map((id) => `/chef/shifts/${id}`).join(" ");
  useEffect(() => {
    void keepOnlyPages(paths.split(" ")).catch(() => undefined);
  }, [paths]);
  return null;
}
