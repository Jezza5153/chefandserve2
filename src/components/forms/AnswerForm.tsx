"use client";

import { startTransition, useActionState, type FormEvent, type ReactNode } from "react";

/** Saves and redirects, or saves nothing and returns the sentence that says why. */
export type AnswerAction = (previous: string | null, formData: FormData) => Promise<string | null>;

/**
 * A form that says why nothing was saved, with everything still filled in.
 *
 * React empties a form after its action. That is why it is sent from `onSubmit`; `action` is
 * for a browser without scripts. After a redirect the form starts fresh.
 */
export function AnswerForm({
  action,
  className,
  children,
}: {
  action: AnswerAction;
  className?: string;
  children: ReactNode;
}) {
  const [answer, send, busy] = useActionState(action, null);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = new FormData(e.currentTarget);
    if (!busy) startTransition(() => send(typed));
  }

  return (
    <form action={send} onSubmit={submit} className={className}>
      {children}
      {answer && !busy ? (
        <p role="alert" className="col-span-full rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {answer}
        </p>
      ) : null}
    </form>
  );
}
