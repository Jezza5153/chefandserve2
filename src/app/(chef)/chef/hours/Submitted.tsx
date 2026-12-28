"use client";

import { useSearchParams } from "next/navigation";

import { useT } from "@/lib/i18n/LocaleProvider";

/** The chef comes back here after sending hours in: `/chef/hours?ok=submitted`. */
export function Submitted() {
  const t = useT();
  if (useSearchParams()?.get("ok") !== "submitted") return null;
  return (
    <p role="status" className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
      {t.hours.okSubmitted}
    </p>
  );
}
