"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/**
 * The button of a form, off while the form is on its way. A second click would send a message
 * twice, or put "was al geannuleerd" over the names of the people who still have to be called.
 */
export function SubmitOnce({ className, children }: { className: string; children: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={`${className} disabled:opacity-50`}>
      {children}
    </button>
  );
}
