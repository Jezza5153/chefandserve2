"use client";

import type { ReactNode } from "react";

import { AnswerForm } from "@/components/forms/AnswerForm";

/**
 * A form with something typed in it, for an action that answers by going to a page. Does the connection
 * drop while it is on its way, then the form stays, filled in, and says so.
 */
export function TypedForm({
  action,
  className,
  children,
}: {
  action: (typed: FormData) => Promise<void> | void;
  className?: string;
  children: ReactNode;
}) {
  async function send(_: string | null, typed: FormData) {
    await action(typed);
    return null;
  }
  return (
    <AnswerForm action={send} className={className}>
      {children}
    </AnswerForm>
  );
}
