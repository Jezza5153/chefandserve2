"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { startTransition, type ReactNode } from "react";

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

type Card = {
  locale?: Locale;
  digest?: string;
  /** What the code is called: for a chef or client it is something to tell the office. */
  codeLabel?: string;
  onRetry: () => void;
  /** The way back to the first page. Left out on that page itself. */
  homeLink?: (label: string, className: string) => ReactNode;
};

/** The card itself, without anything of the router: `global-error.tsx` has none. */
export function ErrorCard({ locale = "nl", digest, codeLabel, onRetry, homeLink }: Card) {
  const t = TEXT[locale];
  return (
    <div role="alert" lang={locale} className="mx-auto max-w-xl rounded-lg border border-ink-200 bg-white p-6">
      <h1 className="font-serif text-2xl text-ink-900">{t.title}</h1>
      <p className="mt-3 text-sm text-ink-700">{t.check}</p>
      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" className={`${btnClass} min-h-11`} onClick={onRetry}>
          {t.again}
        </button>
        {homeLink?.(t.home, `${btnSecondaryClass} inline-flex min-h-11 items-center`)}
      </div>
      <p className="mt-6 text-sm text-ink-700">
        {t.stuck} <CallOffice locale={locale} />
      </p>
      {digest ? (
        <p className="mt-3 text-xs text-ink-700">
          {codeLabel ?? t.code}: {digest}
        </p>
      ) : null}
    </div>
  );
}

/**
 * What somebody sees when a page or a button fails. The text of the error can hold names or queries
 * and is never shown: the log has it under `digest`.
 */
export function ErrorHelp({
  error,
  reset,
  home,
  ...card
}: PageError & { home: string } & Pick<Card, "locale" | "codeLabel">) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <ErrorCard
      {...card}
      digest={error.digest}
      onRetry={() =>
        startTransition(() => {
          router.refresh();
          reset();
        })
      }
      homeLink={
        pathname === home
          ? undefined
          : (label, className) => (
              <Link href={home} className={className}>
                {label}
              </Link>
            )
      }
    />
  );
}
