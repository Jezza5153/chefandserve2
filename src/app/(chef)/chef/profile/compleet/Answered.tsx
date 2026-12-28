"use client";

import { useSearchParams } from "next/navigation";

import { useT } from "@/lib/i18n/LocaleProvider";

/** What became of a proposal from the CV: `/chef/profile/compleet?ok=saved`. */
export function Answered() {
  const { answered } = useT().completeness;
  const ok = useSearchParams()?.get("ok") ?? "";
  if (!Object.hasOwn(answered, ok)) return null;
  return (
    <p
      role={ok === "gone" ? "alert" : "status"}
      className="mt-4 rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-900"
    >
      {answered[ok as keyof typeof answered]}
    </p>
  );
}
