"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { startTransition } from "react";

import { CallOffice } from "@/components/CallOffice";
import { btnClass, btnSecondaryClass } from "@/components/forms/Fields";
import type { Locale } from "@/lib/i18n/locales";

const TEXT: Record<Locale, { title: string; check: string; again: string; home: string; stuck: string; code: string }> = {
  nl: {
    title: "Er ging iets mis aan onze kant",
    check: "Net op een knop gedrukt? Kijk dan eerst of het toch is gelukt.",
    again: "Probeer opnieuw",
    home: "Naar het begin",
    stuck: "Blijft het misgaan?",
    code: "Meldcode voor kantoor",
  },
  en: {
    title: "Something went wrong on our side",
    check: "Did you just press a button? Then first check if it worked after all.",
    again: "Try again",
    home: "Back to the start",
    stuck: "Does it keep going wrong?",
    code: "Code for the office",
  },
};

/** What `error.tsx` gets from Next. */
export type PageError = { error: Error & { digest?: string }; reset: () => void };

/**
 * What somebody sees when a page or a button fails. The text of the error can hold names or queries
 * and is never shown: the log has it under `digest`.
 */
export function ErrorHelp({ error, reset, home, locale = "nl" }: PageError & { home: string; locale?: Locale }) {
  const router = useRouter();
  const pathname = usePathname();
  const t = TEXT[locale];
  return (
    <div role="alert" lang={locale} className="mx-auto max-w-xl rounded-lg border border-ink-200 bg-white p-6">
      <h1 className="font-serif text-2xl text-ink-900">{t.title}</h1>
      <p className="mt-3 text-sm text-ink-700">{t.check}</p>
      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          className={`${btnClass} min-h-11`}
          onClick={() =>
            startTransition(() => {
              router.refresh();
              reset();
            })
          }
        >
          {t.again}
        </button>
        {pathname === home ? null : (
          <Link href={home} className={`${btnSecondaryClass} inline-flex min-h-11 items-center`}>
            {t.home}
          </Link>
        )}
      </div>
      <p className="mt-6 text-sm text-ink-700">
        {t.stuck} <CallOffice locale={locale} />
      </p>
      {error.digest ? (
        <p className="mt-3 text-xs text-ink-700">
          {t.code}: {error.digest}
        </p>
      ) : null}
    </div>
  );
}
