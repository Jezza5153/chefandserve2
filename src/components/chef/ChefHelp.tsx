"use client";

import { CallOffice } from "@/components/CallOffice";
import { useLocale, useT } from "@/lib/i18n/LocaleProvider";
import { fill } from "@/lib/i18n/locales";
import { officePhone, site } from "@/lib/site";

type Topic = "shift" | "geld" | "algemeen";

/**
 * The questions chefs ask most, with the way to the office under them (mail when no number is known).
 * `topics` shows a part of them, for example only those about money.
 */
export function ChefHelp({ topics, phone = officePhone() }: { topics?: Topic[]; phone?: string | null }) {
  const { help: t, money } = useT();
  const locale = useLocale();
  const who = phone ? fill(t.whoCall, { phone }) : fill(t.whoMail, { email: site.email });
  const all: { topic: Topic; q: string; a: string }[] = [
    { topic: "shift", q: t.hoursQ, a: t.hoursA },
    { topic: "shift", q: t.illQ, a: `${t.illA} ${phone ? t.illCall : t.illMail}` },
    { topic: "shift", q: t.longerQ, a: t.longerA },
    { topic: "shift", q: t.startQ, a: t.startA },
    { topic: "geld", q: t.paidQ, a: t.paidA },
    { topic: "geld", q: t.claimsQ, a: t.claimsA },
    { topic: "algemeen", q: t.whoQ, a: `${who} ${t.whoUnsafe}` },
  ];

  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white p-5">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {topics?.includes("geld") ? money.helpTitle : t.title}
      </p>
      <div className="mt-3 divide-y divide-ink-100">
        {all
          .filter((item) => !topics || topics.includes(item.topic))
          .map((item) => (
            <details key={item.q} className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 py-2 text-sm font-medium text-ink-900 marker:hidden">
                <span aria-hidden className="text-ink-400 group-open:rotate-90">
                  ▸
                </span>
                {item.q}
              </summary>
              <p className="pb-3 pl-4 text-sm leading-relaxed text-ink-700">{item.a}</p>
            </details>
          ))}
      </div>
      <p className="mt-4 text-sm text-ink-700">
        {t.stuck} <CallOffice locale={locale} phone={phone} />
      </p>
    </section>
  );
}
