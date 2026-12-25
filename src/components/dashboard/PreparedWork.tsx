/**
 * "Klaar voor jou": at most five things that wait for this person, under the signals of the page and
 * never the same as those. Nothing to do, or AI_PREPARED_ENABLED off: nothing on the page.
 */
import Link from "next/link";

import { PrepareCard } from "@/components/ai/PrepareCard";
import { AnswerForm } from "@/components/forms/AnswerForm";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { assistantReady } from "@/lib/ai/read-model/assistant-ready";
import { preparedWork } from "@/lib/domain/prepared-work";
import { env } from "@/lib/env";
import { mayOpen } from "@/lib/rbac/catalog";

import { putAway } from "./list-actions";

const PILL = "rounded-full border px-3 font-ui text-xs font-medium";

export async function PreparedWork({
  userId,
  rights,
  page,
  alreadyShown,
  className = "",
}: {
  userId: string;
  rights: ReadonlySet<string>;
  page: "/admin/business" | "/admin/planning";
  /** The keys of the signals on this page. */
  alreadyShown: string[];
  className?: string;
}) {
  if (env.AI_PREPARED_ENABLED !== "true") return null;
  const items = await preparedWork({ userId, rights, now: new Date(), alreadyShown });
  if (items.length === 0) return null;
  // The card stands in the chat, so without the chat there is only the page to do it on.
  const inChat = items.some((item) => item.does) && (await assistantReady());

  const button = (item: (typeof items)[number], step: "later" | "dismiss", label: string) => (
    <AnswerForm action={putAway}>
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="key" value={item.key} />
      <input type="hidden" name="fingerprint" value={item.fingerprint} />
      <input type="hidden" name="step" value={step} />
      <SubmitButton aria-label={`${label}: ${item.title}`} className={`${PILL} border-ink-200 text-ink-700 hover:bg-ink-50`}>
        {label}
      </SubmitButton>
    </AnswerForm>
  );

  return (
    <section className={`rounded-xl border border-ink-200 bg-white p-5 ${className}`}>
      <h2 className="font-serif text-lg text-ink-900">Klaar voor jou</h2>
      <ul className="mt-2 divide-y divide-ink-100">
        {items.map((item) => (
          <li key={item.key} className="py-2.5">
            <p className="text-sm text-ink-900">{item.title}</p>
            <p className="mt-0.5 text-xs text-ink-600">{item.why}</p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {inChat && item.does ? (
                <PrepareCard
                  line={item.key}
                  label={item.does}
                  about={item.title}
                  className={`${PILL} min-h-11 border-burgundy bg-burgundy text-white hover:bg-burgundy-900`}
                />
              ) : null}
              {mayOpen(item.href, rights) ? (
                <Link
                  href={item.href}
                  aria-label={`Bekijk: ${item.title}`}
                  className={`${PILL} inline-flex min-h-11 items-center border-burgundy/40 text-burgundy hover:bg-burgundy/5`}
                >
                  Bekijk
                </Link>
              ) : null}
              {button(item, "later", "Later")}
              {button(item, "dismiss", "Niet meer hierover")}
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-ink-600">
        Later is over vier uur. Niet meer hierover: het komt pas terug als er iets aan verandert.
      </p>
    </section>
  );
}
