"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { forgetKeptPage } from "@/lib/kept-pages";

/** Takes the copy of this page off the phone. */
export function ForgetCopy() {
  const path = usePathname();
  useEffect(() => {
    if (path) void forgetKeptPage(path).catch(() => undefined);
  }, [path]);
  return null;
}
