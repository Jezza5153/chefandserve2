import Link from "next/link";

import { CallOffice } from "@/components/CallOffice";
import type { PortalAnswer } from "@/lib/domain/portal-questions";
import { getDict } from "@/lib/i18n/get-dict";
import type { Locale } from "@/lib/i18n/locales";

/** What people ask most, with the answer behind it. Opens without script. Behind `PORTAL_QUESTIONS_ENABLED`. */
export function QuickQuestions({ answers, locale = "nl" }: { answers: PortalAnswer[]; locale?: Locale }) {
  const t = getDict(locale).questions;
  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white p-5">
      <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">{t.title}</h2>
      <div className="mt-3 divide-y divide-ink-100">
        {answers.map(({ question, lines, link }) => (
          <details key={question} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 py-2 text-sm font-medium text-ink-900 [&::-webkit-details-marker]:hidden">
              <span aria-hidden className="text-ink-400 group-open:rotate-90">
                ▸
              </span>
              {question}
            </summary>
            <div className="break-words pb-3 pl-4 text-sm leading-relaxed text-ink-900">
              {lines.map((line, i) => (
                <p key={i} className="mb-1">
                  {line}
                </p>
              ))}
              <Link
                href={link.href}
                className="inline-flex min-h-11 items-center font-medium text-burgundy underline underline-offset-4"
              >
                {link.label}
              </Link>
              <p className="mt-2 text-ink-700">
                {t.wrong} <CallOffice locale={locale} />
              </p>
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
