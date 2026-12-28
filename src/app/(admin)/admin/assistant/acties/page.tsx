/**
 * /admin/assistant/acties, "Wat deed de assistent": what this person had done in the last thirty days,
 * with the button that puts it back. A chat ends after a night, so there it is soon out of sight. It
 * works while the assistant is off.
 */
import { AnswerForm } from "@/components/forms/AnswerForm";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { DetailShell } from "@/components/ui/DetailShell";
import { audienceOf } from "@/lib/ai/config";
import { ownActions, type OwnAction } from "@/lib/ai/runtime/store";
import { isImpersonating } from "@/lib/domain/impersonation";
import { amsterdamDayKey, formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { requirePermission } from "@/lib/permissions";

import { putBack } from "./actions";

export const metadata = { title: "Wat deed de assistent", robots: { index: false } };
export const dynamic = "force-dynamic";

const DAYS = 30;

export default async function WhatItDidPage() {
  const { user } = await requirePermission("assistant", "use");
  const surface = audienceOf(user);
  const lookingAlong = await isImpersonating();
  const now = new Date();
  const since = new Date(now.getTime() - DAYS * 86_400_000);
  const done = surface && !lookingAlong ? await ownActions({ userId: user.id, surface }, since) : { rows: [], total: 0 };
  const days = new Map<string, OwnAction[]>();
  for (const row of done.rows) {
    const day = amsterdamDayKey(row.at);
    days.set(day, [...(days.get(day) ?? []), row]);
  }

  return (
    <DetailShell className="mx-auto max-w-3xl" backHref="/admin/assistant" backLabel="Assistent" eyebrow="Assistent" title="Wat deed de assistent">
      <p className="mt-2 text-sm text-ink-700">
        Wat jij in de afgelopen {DAYS} dagen door de assistent liet doen. Een collega ziet dit niet. Gesprekken die je hebt gewist, staan hier niet bij.
      </p>
      {lookingAlong ? <p className="mt-6 text-sm text-ink-600">Dit is privé. Je ziet het niet terwijl je meekijkt.</p> : null}
      {!lookingAlong && days.size === 0 ? <p className="mt-6 text-sm text-ink-600">De assistent heeft nog niets voor je gedaan.</p> : null}
      {[...days].map(([day, actions]) => (
        <section key={day} className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
          <h2 className="font-serif text-lg text-ink-900 first-letter:uppercase">{formatDutchDay(day, { weekday: "long", day: "numeric", month: "long" })}</h2>
          <ul className="mt-2 divide-y divide-ink-100">
            {actions.map(({ id, at, text, undo }) => (
              <li key={id} className="py-3">
                <p className="text-sm text-ink-900 [overflow-wrap:anywhere]">
                  <span className="text-ink-600">{formatDutchTime(at)}</span> {text}
                </p>
                {undo?.said ? <p className="mt-1 text-sm text-ink-600">{undo.said}</p> : null}
                {undo && !undo.said ? (
                  <AnswerForm action={putBack} className="mt-1">
                    <input type="hidden" name="action" value={id} />
                    <SubmitButton
                      aria-label={`Ongedaan maken: ${text}`}
                      className="min-h-11 rounded-md border border-ink-300 bg-white px-3 py-1 text-sm text-ink-700 disabled:opacity-50 sm:min-h-9"
                    >
                      Ongedaan maken
                    </SubmitButton>
                  </AnswerForm>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {done.total === "meer" ? <p className="mt-4 text-sm text-ink-600">Dit zijn de laatste {done.rows.length}. Er is meer gedaan.</p> : null}
    </DetailShell>
  );
}
