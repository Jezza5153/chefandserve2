"use client";

import { startTransition, useActionState, type FormEvent, type ReactNode } from "react";

import { btnClass, Checkbox } from "@/components/forms/Fields";
import type { Match } from "@/lib/domain/new-people";

/** Why nobody was added. With `same`: who it could already be. */
export type AddAnswer = {
  error: string;
  same?: Match[];
  /** Whether this reader sees enough of them to say that it is somebody else. */
  mayDecide?: boolean;
} | null;
export type AddAction = (previous: AddAnswer, form: FormData) => Promise<AddAnswer>;

/**
 * The form that adds a chef or client. Whoever it could already be stands above the button, and is
 * added only after a person says it is somebody else. Sent from `onSubmit`, as in `AnswerForm`: what
 * was typed stays.
 */
export function AddPersonForm({
  action,
  button,
  again,
  pick,
  children,
}: {
  action: AddAction;
  button: string;
  /** The tick: "Toch als nieuwe chef toevoegen". */
  again: string;
  /** A place to take a match to instead of adding a new one. Its id goes behind `href`. */
  pick?: { label: string; href: string };
  children: ReactNode;
}) {
  const [answer, send, busy] = useActionState(action, null);
  const same = answer?.same ?? [];

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = new FormData(e.currentTarget);
    if (!busy) startTransition(() => send(typed));
  }

  return (
    <form
      action={send}
      onSubmit={submit}
      className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
    >
      {children}
      {answer && !busy ? (
        <div role="alert" className="col-span-full rounded border border-burgundy/30 bg-burgundy/5 px-4 py-3 text-sm text-burgundy">
          <p>{answer.error}</p>
          {same.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {same.map((match) => (
                <li key={match.id} className="rounded border border-ink-200 bg-white px-3 py-2 text-ink-700">
                  {match.record ? (
                    <>
                      {match.href ? (
                        <a href={match.href} target="_blank" rel="noreferrer" className="font-medium text-burgundy underline-offset-4 hover:underline">
                          {match.name ?? "Bekijk"}
                        </a>
                      ) : (
                        <span className="font-medium text-ink-900">{match.name ?? "Onbekend voor jou"}</span>
                      )}{" "}
                      · {match.why}
                      {pick ? (
                        <a href={`${pick.href}${match.id}`} className="ml-2 text-burgundy underline-offset-4 hover:underline">
                          {pick.label}
                        </a>
                      ) : null}
                    </>
                  ) : (
                    match.why
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {same.length > 0 && answer.mayDecide ? (
            // The tick is about these ones: with somebody else on the list it is empty again.
            <div key={same.map((match) => match.id).join()} className="mt-3">
              {same.map((match) => (
                <input key={match.id} type="hidden" name="seen" value={match.id} />
              ))}
              <Checkbox name="again" label={again} />
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="col-span-full flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink-500">
          Toevoegen stuurt geen bericht en geeft geen login. Uitnodigen kan daarna op het profiel.
        </p>
        <button type="submit" disabled={busy} className={btnClass}>
          {button}
        </button>
      </div>
    </form>
  );
}
