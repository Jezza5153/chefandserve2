"use client";

import { startTransition, useActionState, useState, type FormEvent, type ReactNode } from "react";

import type { AnswerAction } from "@/components/forms/AnswerForm";
import { Checkbox } from "@/components/forms/Fields";

/**
 * An `AnswerForm` for a chef or client that already exists. When the answer is the question about an
 * address that somebody else has too, there is a tick to save it anyway.
 *
 * `ask` and `field` come from `lib/domain/shared-email`, which reads the database.
 */
export function SharedEmailForm({
  action,
  ask,
  field,
  className,
  children,
}: {
  action: AnswerAction;
  ask: string;
  field: string;
  className?: string;
  children: ReactNode;
}) {
  const [answer, send, busy] = useActionState(action, null);
  const [askedFor, setAskedFor] = useState("");

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = new FormData(e.currentTarget);
    if (busy) return;
    setAskedFor(String(typed.get("email") ?? ""));
    startTransition(() => send(typed));
  }

  return (
    <form action={send} onSubmit={submit} className={className}>
      {children}
      {answer && !busy ? (
        <div role="alert" className="col-span-full rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          <p>{answer}</p>
          {answer.endsWith(ask) ? (
            <div className="mt-2">
              <Checkbox key={askedFor} name={field} value={askedFor} label="Toch met dit e-mailadres" />
            </div>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
