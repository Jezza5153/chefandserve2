"use client";

import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";

import { forgetKeptPages } from "@/lib/kept-pages";

/**
 * Takes the kept pages off this device first, then logs out: without a connection only the first
 * works, and then it says so.
 */
export function SignOutButton({
  action,
  label,
  failed,
}: {
  action: () => Promise<void>;
  label: string;
  failed: string;
}) {
  const [stillIn, setStillIn] = useState(false);
  const [busy, startTransition] = useTransition();

  return (
    <form
      action={action}
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          await forgetKeptPages().catch(() => undefined);
          // While somebody looks along, the middleware refuses whatever pages like Facturen and Privacy
          // send, logging out as well. So that ends first, at an address that is not behind it. Always:
          // a tab that was open before does not show that somebody looks along.
          await fetch("/api/impersonate/stop", { method: "POST", redirect: "manual" }).catch(() => undefined);
          try {
            await action();
          } catch (error) {
            unstable_rethrow(error);
            setStillIn(true);
          }
        });
      }}
    >
      <button
        type="submit"
        disabled={busy}
        // The room around it makes it 44 px high to tap, without moving what is around it.
        className="-my-3 inline-flex min-h-11 items-center font-ui text-[11px] uppercase tracking-[0.18em] text-ink-700 hover:text-burgundy disabled:opacity-50"
      >
        ← {label}
      </button>
      {stillIn ? (
        <p role="alert" className="mt-3 max-w-64 text-left text-sm text-ink-900">
          {failed}
        </p>
      ) : null}
    </form>
  );
}
