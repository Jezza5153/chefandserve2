/**
 * "Precies volgens planning": hours as planned in one tap. Only the break is asked, and nothing is chosen
 * for the chef. The action goes straight into `AnswerForm`: that way the form also sends without script.
 */
import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { formatDutchTime } from "@/lib/dutch-time";
import type { Dict } from "@/lib/i18n/get-dict";
import { fill } from "@/lib/i18n/locales";

export const PLANNED_BREAKS = [0, 30, 60] as const;

export function AsPlannedForm({
  t,
  placementId,
  start,
  end,
  action,
  errorMsg,
}: {
  t: Dict;
  placementId: string;
  start: Date;
  end: Date;
  action: AnswerAction;
  errorMsg: string | null;
}) {
  const words = t.hours.asPlanned;
  return (
    <section className="mt-8 rounded-lg border-2 border-burgundy/40 bg-burgundy/5 p-5">
      <p className="text-sm text-ink-900">
        {fill(words.intro, { start: formatDutchTime(start), end: formatDutchTime(end) })}
      </p>
      <AnswerForm action={action} className="mt-3 space-y-4">
        <input type="hidden" name="placementId" value={placementId} />
        <fieldset>
          <legend className="mb-2 font-ui text-sm font-medium text-ink-800">{words.breakQuestion}</legend>
          <div className="flex flex-wrap gap-2">
            {PLANNED_BREAKS.map((minutes) => (
              <label
                key={minutes}
                className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border border-ink-200 bg-white px-4 text-sm font-medium text-ink-700 focus-within:ring-2 focus-within:ring-burgundy has-[:checked]:border-burgundy has-[:checked]:bg-burgundy has-[:checked]:text-white"
              >
                <input type="radio" name="breakMinutes" value={minutes} required className="sr-only" />
                {minutes === 0 ? t.hours.breakNone : `${minutes} min`}
              </label>
            ))}
          </div>
        </fieldset>
        {errorMsg ? (
          <p role="alert" className="text-sm text-burgundy">
            {errorMsg}
          </p>
        ) : null}
        <SubmitButton
          busyText={t.common.busy}
          className="w-full rounded-full bg-burgundy px-6 py-4 font-ui text-[12px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
        >
          {words.button}
        </SubmitButton>
      </AnswerForm>
      <p className="mt-3 text-sm text-ink-700">{words.otherwise}</p>
    </section>
  );
}
