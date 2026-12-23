"use client";

/**
 * HoursForm — client component for /chef/hours/[placementId].
 *
 * Quick-pick break buttons + live total + verwachte vergoeding.
 * Mobile-first: native datetime-local + number inputs, big tap targets.
 *
 * Server action is passed in as a prop so the parent (server component) can
 * call it without exposing the function across the client/server boundary.
 */

import { useState } from "react";

import { readWorkedTime, type WasWorked } from "./worked-time";
import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";
import { formatDutchDay, skippedTimeMessage } from "@/lib/dutch-time";
import { computeChefAmountCents, formatEuro } from "@/lib/hours-labels";
import { workedIn } from "@/lib/i18n/in-words";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { useLocale, useT } from "@/lib/i18n/LocaleProvider";

type Props = {
  placementId: string;
  defaultStart: string;
  defaultEnd: string;
  /** The times as they are saved now. */
  was?: WasWorked;
  defaultBreakMinutes: number;
  defaultNotes: string;
  chefRateCents: number;
  submitAction: (formData: FormData) => Promise<void> | void;
  errorMsg: string | null;
};

/** Quick-pick break presets, in minutes (0 = "none"; labels come from the dict). */
const QUICK_BREAKS = [0, 15, 30] as const;

export function HoursForm({
  placementId,
  defaultStart,
  defaultEnd,
  was,
  defaultBreakMinutes,
  defaultNotes,
  chefRateCents,
  submitAction,
  errorMsg,
}: Props) {
  const t = useT();
  const locale = useLocale();
  const [start, setStart] = useState(defaultStart);
  const [end, setEnd] = useState(defaultEnd);
  const [breakMinutes, setBreakMinutes] = useState(defaultBreakMinutes);
  const [customBreak, setCustomBreak] = useState(
    !QUICK_BREAKS.some((m) => m === defaultBreakMinutes),
  );
  const breakLabel = (m: number) => (m === 0 ? t.hours.breakNone : `${m} min`);

  const typed = readWorkedTime(start, end, breakMinutes, was);
  const workedMinutes = typed.ok ? typed.workedMinutes : 0;
  const breakTooLong = !typed.ok && typed.error === "break-too-long";
  const endTooEarly = !typed.ok && typed.error === "bad-times" && start !== "" && end !== "";
  const skippedTime = (value: string) =>
    skippedTimeMessage(value) ? (
      <span role="alert" className="mt-1 block text-xs text-burgundy">
        {fill(t.hours.errSkippedTime, {
          time: value.slice(11, 16),
          date: formatDutchDay(value.slice(0, 10), { day: "numeric", month: "long" }, INTL_TAG[locale]),
        })}
      </span>
    ) : null;

  return (
    <TypedForm action={submitAction} className="mt-8 space-y-6">
      <input type="hidden" name="placementId" value={placementId} />

      {/* Start / End */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="block">
          <span className="mb-1 block font-ui text-[13px] font-medium text-ink-800">
            {t.hours.startLabel}
          </span>
          <input
            type="datetime-local"
            name="startedAt"
            required
            value={start}
            onChange={(e) => setStart(e.target.value)}
            className={`${fieldClass} min-w-0`}
          />
          {skippedTime(start)}
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[13px] font-medium text-ink-800">
            {t.hours.endLabel}
          </span>
          <input
            type="datetime-local"
            name="endedAt"
            required
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            className={`${fieldClass} min-w-0`}
          />
          {skippedTime(end)}
          {endTooEarly ? (
            <span role="alert" className="mt-1 block text-xs text-burgundy">
              {t.hours.errBadTimes}
            </span>
          ) : null}
        </label>
      </div>

      {/* Break — quick picks + custom */}
      <div>
        <span className="mb-2 block font-ui text-[13px] font-medium text-ink-800">
          {t.hours.breakLabel}
        </span>
        <div className="flex flex-wrap gap-2">
          {QUICK_BREAKS.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setBreakMinutes(m);
                setCustomBreak(false);
              }}
              aria-pressed={!customBreak && breakMinutes === m}
              className={`min-h-11 min-w-11 rounded-full border px-4 py-2 text-sm font-medium transition-colors ${
                !customBreak && breakMinutes === m
                  ? "border-burgundy bg-burgundy text-white"
                  : "border-ink-200 bg-white text-ink-700 hover:border-burgundy/40"
              }`}
            >
              {breakLabel(m)}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setCustomBreak(true)}
            aria-pressed={customBreak}
            className={`min-h-11 rounded-full border px-4 py-2 text-sm font-medium transition-colors ${
              customBreak
                ? "border-burgundy bg-burgundy text-white"
                : "border-ink-200 bg-white text-ink-700 hover:border-burgundy/40"
            }`}
          >
            {t.hours.breakCustom}
          </button>
        </div>
        {customBreak ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="number"
              aria-label={t.hours.breakLabel}
              name="breakMinutes"
              min={0}
              max={480}
              step={5}
              value={breakMinutes}
              onChange={(e) => setBreakMinutes(Number(e.target.value) || 0)}
              className="min-h-11 w-24 rounded border border-ink-500 bg-white px-3 py-2 text-base text-ink-900 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
            />
            <span className="text-sm text-ink-700">{t.hours.breakMinutesUnit}</span>
          </div>
        ) : (
          <input type="hidden" name="breakMinutes" value={breakMinutes} />
        )}
        {breakTooLong ? (
          <p role="alert" className="mt-2 text-xs text-burgundy">
            {t.hours.breakTooLong}
          </p>
        ) : null}
      </div>

      {/* Notes */}
      <label className="block">
        <span className="mb-1 block font-ui text-[13px] font-medium text-ink-800">
          {t.hours.notesLabel}
        </span>
        <span className="mb-2 block text-xs leading-relaxed text-ink-500">
          {t.hours.notesHint}
        </span>
        <textarea
          name="chefNotes"
          rows={3}
          defaultValue={defaultNotes}
          placeholder={t.hours.notesPlaceholder}
          className={`${fieldClass} placeholder-ink-500`}
        />
      </label>

      {/* Live totals */}
      <div className="rounded-lg border border-ink-200 bg-bg-gray p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
            {t.hours.totalWorked}
          </span>
          <span className="font-mono text-lg text-ink-900">
            {workedIn(t, workedMinutes)}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
            {t.hours.expectedCompensation}
          </span>
          <span className="font-mono text-lg text-burgundy">
            {chefRateCents ? formatEuro(computeChefAmountCents(workedMinutes, chefRateCents)) : t.hours.rateUnknown}
          </span>
        </div>
      </div>

      {errorMsg && !endTooEarly ? (
        <p role="alert" className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {errorMsg}
        </p>
      ) : null}

      <p className="text-xs leading-relaxed text-ink-500">{t.hours.submitDisclaimer}</p>

      <SubmitButton
        busyText={t.common.busy}
        disabled={breakTooLong || workedMinutes === 0}
        className="w-full rounded-full bg-burgundy px-6 py-4 font-ui text-[12px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
      >
        {t.hours.submitHours}
      </SubmitButton>
    </TypedForm>
  );
}
