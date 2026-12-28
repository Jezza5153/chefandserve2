/**
 * "Mijn lijstje": what this person wants to be reminded of, with a button for each thing you do with it.
 * On the page he starts on. It is private, so whoever looks along as him does not get to read it.
 */
import { AnswerForm } from "@/components/forms/AnswerForm";
import { SubmitButton } from "@/components/forms/SubmitButton";
import type { OfficeReminder } from "@/lib/db/schema";
import { isImpersonating } from "@/lib/domain/impersonation";
import { dayInWords, listReminders } from "@/lib/domain/office-reminders";
import { amsterdamDayKey, amsterdamMidnightUtc, formatDutchTime } from "@/lib/dutch-time";

import { addToMyList, stepReminder } from "./list-actions";

/** So many stand open on the page; the rest is one click away. */
const SHOWN = 5;

const STEPS = { done: "Klaar", tomorrow: "Morgen", "next-week": "Volgende week", reopen: "Zet terug" };
const INPUT = "min-h-11 rounded border border-ink-300 bg-white px-3 text-sm text-ink-900";

function whenText({ dueAt, wholeDay }: OfficeReminder, today: string): { text: string; late: boolean } {
  if (!dueAt) return { text: "zonder datum", late: false };
  const day = amsterdamDayKey(dueAt);
  const text = dayInWords(day, today) + (wholeDay ? "" : ` om ${formatDutchTime(dueAt)}`);
  return day < today ? { text: `te laat, was ${text}`, late: true } : { text, late: false };
}

export async function MyReminders({
  userId,
  page,
  className = "",
}: {
  userId: string;
  page: "/admin/business" | "/admin/planning";
  className?: string;
}) {
  const box = `rounded-xl border border-ink-200 bg-white p-5 ${className}`;
  const title = <h2 className="font-serif text-lg text-ink-900">Mijn lijstje</h2>;
  if (await isImpersonating()) {
    return (
      <section className={box}>
        {title}
        <p className="mt-1 text-sm text-ink-600">Dit lijstje is privé. Je ziet het niet terwijl je meekijkt.</p>
      </section>
    );
  }

  const today = amsterdamDayKey(new Date());
  const all = await listReminders(userId, { doneSince: amsterdamMidnightUtc(today) });
  const open = all.filter((r) => !r.doneAt);
  const done = all.filter((r) => r.doneAt);
  const now = open.filter((r) => r.dueAt && amsterdamDayKey(r.dueAt) <= today);
  const shown = now.slice(0, SHOWN);
  const rest = open.filter((r) => !shown.includes(r));
  const newest = all.reduce((last, r) => (r.createdAt > last ? r.createdAt : last), new Date(0));

  const button = (r: OfficeReminder, step: keyof typeof STEPS) => (
    <AnswerForm key={step} action={stepReminder}>
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="id" value={r.id} />
      <input type="hidden" name="step" value={step} />
      <SubmitButton
        aria-label={`${STEPS[step]}: ${r.body}`}
        className={`rounded-full border px-3 font-ui text-xs font-medium ${
          step === "done" ? "border-burgundy/40 text-burgundy hover:bg-burgundy/5" : "border-ink-200 text-ink-700 hover:bg-ink-50"
        }`}
      >
        {STEPS[step]}
      </SubmitButton>
    </AnswerForm>
  );
  const rows = (list: OfficeReminder[], steps: (keyof typeof STEPS)[]) => (
    <ul className="mt-2 divide-y divide-ink-100">
      {list.map((r) => {
        const when = whenText(r, today);
        return (
          <li key={r.id} className="py-2.5">
            <p className={`break-words text-sm ${r.doneAt ? "text-ink-600 line-through" : "text-ink-900"}`}>{r.body}</p>
            {r.doneAt ? null : (
              <p className={`text-xs ${when.late ? "font-medium text-red-700" : "text-ink-600"}`}>{when.text}</p>
            )}
            <div className="mt-1.5 flex flex-wrap gap-2">{steps.map((step) => button(r, step))}</div>
          </li>
        );
      })}
    </ul>
  );
  const more = (label: string, list: OfficeReminder[], steps: (keyof typeof STEPS)[]) =>
    list.length > 0 ? (
      <details className="mt-3">
        <summary className="cursor-pointer py-1 text-sm text-ink-700 hover:text-burgundy">
          {label} ({list.length})
        </summary>
        {rows(list, steps)}
      </details>
    ) : null;

  return (
    <section className={box}>
      {title}
      <p className="mt-1 text-xs text-ink-600">Alleen jij ziet dit.</p>
      {shown.length > 0 ? (
        rows(shown, ["done", "tomorrow", "next-week"])
      ) : (
        <p className="mt-2 text-sm text-ink-600">
          {open.length > 0 ? "Vandaag hoeft er niets." : "Er staat niets op je lijstje."}
        </p>
      )}
      {more(now.length > SHOWN ? "Nog meer" : "Later of zonder datum", rest, ["done", "tomorrow", "next-week"])}
      {more("Vandaag afgevinkt", done, ["reopen"])}

      <details className="mt-3">
        <summary className="cursor-pointer py-1 text-sm font-medium text-burgundy hover:underline">Iets toevoegen</summary>
        {/* A new row gives the form another key, so it is empty for the next one. */}
        <AnswerForm key={newest.getTime()} action={addToMyList} className="mt-2 grid grid-cols-2 gap-2">
          <input type="hidden" name="page" value={page} />
          <label className="col-span-full grid gap-1 text-xs text-ink-700">
            Wat wil je onthouden?
            <input name="body" required maxLength={300} className={INPUT} />
          </label>
          <label className="grid gap-1 text-xs text-ink-700">
            Dag (mag leeg)
            <input type="date" name="day" min={today} className={INPUT} />
          </label>
          <label className="grid gap-1 text-xs text-ink-700">
            Tijd (mag leeg)
            <input type="time" name="time" className={INPUT} />
          </label>
          <SubmitButton className="col-span-full rounded-full bg-burgundy px-4 font-ui text-xs font-medium text-white hover:bg-burgundy/90">
            Zet op mijn lijst
          </SubmitButton>
        </AnswerForm>
      </details>
    </section>
  );
}
