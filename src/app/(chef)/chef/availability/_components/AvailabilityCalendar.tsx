"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { addDaysToKey, formatDutchDay, getAmsterdamWeekRange, weekdayOfKey } from "@/lib/dutch-time";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { useLocale, useT } from "@/lib/i18n/LocaleProvider";

import { readTap, type Period } from "./pick-days";

type Props = {
  /** The Dutch day it is now, as YYYY-MM-DD. The phone may stand in another time zone. */
  today: string;
  weeks: number; // typically 8
  /** Server-side set of ISO YYYY-MM-DD strings that are currently BLOCKED. */
  initialBlockedDates: string[];
  /** Blocked by the office or by approved time off: only the office can change these. */
  heldDays: Record<string, "office" | "time_off">;
  /** Days on which the chef is booked, with the shift in words. */
  bookedDays: Record<string, string>;
  /** Server action that flips a single date. */
  toggleDate: (isoDate: string, blocked: boolean) => Promise<void>;
  /** Server action that flips a range. */
  setRange: (startIso: string, endIso: string, blocked: boolean) => Promise<void>;
};

export function AvailabilityCalendar({
  today,
  weeks,
  initialBlockedDates,
  heldDays,
  bookedDays,
  toggleDate,
  setRange,
}: Props) {
  const router = useRouter();
  const t = useT();
  const locale = useLocale();
  const [pending, startTransition] = useTransition();
  const [blocked, setBlocked] = useState(() => new Set(initialBlockedDates));
  const [period, setPeriod] = useState<Period | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The quick buttons above the calendar change these days too.
  const savedDays = initialBlockedDates.join();
  const [shownDays, setShownDays] = useState(savedDays);
  if (savedDays !== shownDays) {
    setShownDays(savedDays);
    setBlocked(new Set(initialBlockedDates));
  }

  const week = getAmsterdamWeekRange(today).days;
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDaysToKey(week[0], i));

  const format = (day: string, options: Intl.DateTimeFormatOptions) =>
    formatDutchDay(day, options, INTL_TAG[locale]);
  const dayLabel = (day: string) => format(day, { weekday: "short", day: "numeric", month: "long" });

  /** Show the days in their new state right away; put them back when saving fails. */
  function save(days: string[], block: boolean, action: () => Promise<void>, message: string | null = null) {
    const next = new Set(blocked);
    for (const d of days) {
      if (block) next.add(d);
      else next.delete(d);
    }
    setBlocked(next);
    startTransition(async () => {
      try {
        await action();
        setSaved(message);
        const booked = block ? days.flatMap((d) => bookedDays[d] ?? []).join(", ") : "";
        setNote(booked ? fill(t.availability.bookedOnBlocked, { shifts: booked }) : null);
        router.refresh();
      } catch {
        setBlocked(blocked);
        setError(t.availability.calendarError);
      }
    });
  }

  function handleClick(day: string, shift: boolean) {
    if (day < today) return;
    setError(null);
    setSaved(null);
    setNote(null);
    const tap = readTap(day, period, shift);
    if (tap.kind === "from") {
      setPeriod({ from: tap.day });
      return;
    }
    setPeriod(null);
    if (tap.kind === "flip") {
      const held = heldDays[tap.day];
      if (held) {
        const text = held === "office" ? t.availability.heldByOffice : t.availability.heldTimeOff;
        setNote(fill(text, { day: dayLabel(tap.day) }));
        return;
      }
      const block = !blocked.has(tap.day);
      save([tap.day], block, () => toggleDate(tap.day, block));
      return;
    }
    const from = tap.days[0];
    const to = tap.days[tap.days.length - 1];
    save(
      tap.days,
      true,
      () => setRange(from, to, true),
      fill(t.availability.periodSaved, { from: dayLabel(from), to: dayLabel(to) }),
    );
  }

  const months = [...new Set(days.map((d) => d.slice(0, 7)))].map((key) => ({
    key,
    days: days.filter((d) => d.startsWith(key)),
  }));

  return (
    <div>
      <div className="rounded-lg border border-burgundy/15 bg-burgundy/5 p-4 text-xs leading-relaxed text-ink-700">
        <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
          Tip
        </p>
        <p className="mt-1">{t.availability.calendarTip}</p>
      </div>

      {!period && (
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            setSaved(null);
            setNote(null);
            setError(null);
            setPeriod({ from: null });
          }}
          className="mt-3 min-h-[44px] rounded-full border border-burgundy/40 bg-white px-5 font-ui text-[12px] font-medium text-burgundy hover:bg-burgundy/5 disabled:opacity-50"
        >
          {t.availability.periodButton}
        </button>
      )}

      {/* Stays in view while the chef scrolls to a later month. */}
      <div className="sticky top-2 z-10 mt-3 text-sm">
        {period && (
          <div className="flex items-center justify-between gap-3 rounded-lg border-2 border-burgundy bg-white px-4 py-2 shadow">
            <p role="status" className="text-ink-900">
              {period.from
                ? fill(t.availability.periodLast, { day: dayLabel(period.from) })
                : t.availability.periodFirst}
            </p>
            <button
              type="button"
              onClick={() => setPeriod(null)}
              className="min-h-[44px] shrink-0 px-2 font-medium text-burgundy"
            >
              {t.common.cancel}
            </button>
          </div>
        )}
        {saved && (
          <p role="status" className="rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-emerald-800">
            ✓ {saved}
          </p>
        )}
        {note && (
          <p role="status" className="mt-1 rounded border border-amber-300 bg-amber-50 px-4 py-2 text-amber-900">
            {note}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded border border-burgundy/30 bg-white px-4 py-2 text-burgundy">
            ⚠ {error}
          </p>
        )}
      </div>

      <div className="mt-6 space-y-8">
        {months.map((m) => (
          <section key={m.key}>
            <h2 className="font-serif text-xl text-ink-900">{format(m.days[0], { month: "long", year: "numeric" })}</h2>
            <div
              className="mt-3 grid gap-1 text-center"
              style={{ gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}
            >
              {week.map((d) => (
                <div
                  key={d}
                  className="py-1 font-ui text-[9px] uppercase tracking-wider text-ink-500"
                >
                  {format(d, { weekday: "short" })}
                </div>
              ))}
              {/* Pad until the first day's weekday */}
              {Array.from({ length: (weekdayOfKey(m.days[0]) + 6) % 7 }, (_, i) => (
                <div key={`pad-${i}`} />
              ))}
              {m.days.map((d) => {
                const isPast = d < today;
                const isToday = d === today;
                const isHeld = d in heldDays;
                const isBlocked = isHeld || blocked.has(d);
                const isRangeStart = period?.from === d;
                const state = isPast
                  ? t.availability.dayPast
                  : isHeld
                    ? t.availability.heldLegend
                    : isBlocked
                      ? t.availability.dayBlocked
                      : t.availability.dayFree;
                // Today ring beats the range ring (range ring still wins
                // if the user explicitly shift-clicked today as the anchor).
                const ring = isRangeStart
                  ? "ring-2 ring-burgundy ring-offset-1"
                  : isToday
                    ? "ring-2 ring-ink-900 ring-offset-1"
                    : "";
                return (
                  <button
                    key={d}
                    type="button"
                    disabled={isPast || pending}
                    onClick={(e) => handleClick(d, e.shiftKey)}
                    className={`aspect-square rounded text-xs font-medium transition-all ${
                      isPast
                        ? "cursor-not-allowed bg-bg-gray text-ink-200"
                        : isHeld
                          ? "bg-ink-700 text-white hover:bg-ink-900"
                          : isBlocked
                            ? "bg-burgundy text-white hover:bg-burgundy-900"
                            : "bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                    } ${ring}`}
                    title={state}
                    aria-label={`${dayLabel(d)}: ${state}`}
                    aria-current={isToday ? "date" : undefined}
                  >
                    {Number(d.slice(8))}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-4 text-xs text-ink-700">
        <span className="flex items-center gap-2">
          <span className="inline-block size-3 rounded bg-emerald-50 ring-1 ring-emerald-200" />
          {t.availability.dayFree}
        </span>
        <span className="flex items-center gap-2">
          <span className="inline-block size-3 rounded bg-burgundy" />
          {t.availability.dayBlocked}
        </span>
        <span className="flex items-center gap-2">
          <span className="inline-block size-3 rounded bg-ink-700" />
          {t.availability.heldLegend}
        </span>
        <span className="flex items-center gap-2">
          <span className="inline-block size-3 rounded bg-bg-gray" />
          {t.availability.dayPast}
        </span>
        <span className="flex items-center gap-2">
          <span className="inline-block size-3 rounded bg-emerald-50 ring-2 ring-ink-900" />
          {t.nav.today}
        </span>
        {pending && <span className="text-burgundy">{t.common.busy}</span>}
      </div>
    </div>
  );
}
