"use client";

import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { useActionState, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { FormBusy } from "@/components/forms/SubmitButton";
import { LOCALE_COOKIE, type Locale } from "@/lib/i18n/locales";

/** Saves and redirects, or saves nothing and returns the sentence that says why. */
export type AnswerAction = (previous: string | null, formData: FormData) => Promise<string | null>;

const NO_ANSWER: Record<Locale, { failed: string; old: string }> = {
  nl: {
    failed: "Er kwam geen antwoord. Heb je verbinding? Wat je invulde staat er nog. Kijk eerst of het toch is gelukt en probeer het dan opnieuw.",
    old: "Deze pagina is intussen vernieuwd. Kopieer wat je invulde en laad de pagina opnieuw.",
  },
  en: {
    failed: "There was no answer. Are you online? What you filled in is still here. First check if it worked after all, then try again.",
    old: "This page has been updated in the meantime. Copy what you filled in and reload the page.",
  },
};

/** Only the chef portal has a second language. */
const pageLocale = (): Locale =>
  location.pathname.startsWith("/chef") && document.cookie.split("; ").includes(`${LOCALE_COOKIE}=en`) ? "en" : "nl";

/** No connection, or an error on the server. The way to another page (a redirect) goes on. */
export function noAnswer(e: unknown): string {
  unstable_rethrow(e);
  return NO_ANSWER[pageLocale()][unstable_isUnrecognizedActionError(e) ? "old" : "failed"];
}

/**
 * A form that says why nothing was saved, with everything still filled in. Also when the connection
 * drops while it is on its way.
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
  const [posted, post] = useActionState(action, null);
  const [answer, setAnswer] = useState(posted);
  const [busy, start] = useTransition();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const typed = new FormData(e.currentTarget);
    start(async () => {
      const said = await action(answer, typed).catch(noAnswer);
      // After an await React no longer knows that this belongs to the same transition.
      start(() => setAnswer(said));
    });
  }

  return (
    <form action={post} onSubmit={submit} className={className}>
      <FormBusy.Provider value={busy}>{children}</FormBusy.Provider>
      {answer && !busy ? (
        <p role="alert" className="col-span-full rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {answer}
        </p>
      ) : null}
    </form>
  );
}
