/**
 * TrustTimeline — PR-CHEF-1.
 *
 * The visual chain that appears on every shift_hours row across chef/klant/admin.
 *
 *   ●━━━●━━━●━━━○━━━○
 *   Chef    Klant   Chef&Serve   Uitbetaling   Betaald
 *   ✓ 21mei ✓ 22mei  ⏳ wacht    ○ later       ○ later
 *
 * Mobile-first: at <480px, dots become vertical stack with labels on the
 * right. The chain length is ALWAYS 5 dots — never collapsed — so users get
 * predictable progress signaling.
 *
 * Server component — pure data render, no client interactivity.
 */

import { formatDutchDay } from "@/lib/dutch-time";
import type { TimelineStep } from "@/lib/hours-labels";
import { nl, type Dict } from "@/lib/i18n/dictionaries/nl";

type Words = Dict["hours"]["timeline"];

/** `locale` is for the dates, `words` for the text: a chef reads both in the chosen language. */
export function TrustTimeline({
  steps,
  locale,
  words = nl.hours.timeline,
}: {
  steps: TimelineStep[];
  locale?: string;
  words?: Words;
}) {
  return (
    <div className="rounded-lg border border-ink-200 bg-white p-4">
      {/* Desktop: horizontal. The line runs from the middle of one step to the middle of the next. */}
      <ol className="hidden sm:flex">
        {steps.map((step, i) => (
          <li key={step.key} className="relative flex-1 px-1 text-center">
            {i === steps.length - 1 ? null : <span aria-hidden className={`absolute left-1/2 top-[11px] h-0.5 w-full ${lineAfter(step)}`} />}
            <span className="relative inline-flex h-6 items-center bg-white px-1">
              <Dot state={step.state} />
            </span>
            <p className="mt-1 text-[10px] font-medium uppercase tracking-wider text-ink-700">{words[step.key]}</p>
            <p className="mt-0.5 text-[10px] text-ink-500">{formatStepStatus(step, words, locale)}</p>
          </li>
        ))}
      </ol>

      {/* Mobile: vertical */}
      <ol className="space-y-3 sm:hidden">
        {steps.map((step) => (
          <li key={step.key} className="flex items-start gap-3">
            <Dot state={step.state} />
            <div className="min-w-0 flex-1">
              <p className="text-sm leading-tight text-ink-900">{words[step.key]}</p>
              <p className="mt-0.5 text-xs text-ink-500">
                {formatStepStatus(step, words, locale)}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ---------- bits ----------------------------------------------------- */

const lineAfter = (step: TimelineStep) =>
  step.state === "done" ? "bg-burgundy" : step.state === "rejected" ? "bg-burgundy/40" : "bg-ink-200";

function Dot({
  state,
}: {
  state: "done" | "current" | "future" | "rejected";
}) {
  const base = "inline-block size-3 shrink-0 rounded-full border-2";
  switch (state) {
    case "done":
      return <span className={`${base} border-burgundy bg-burgundy`} />;
    case "current":
      return (
        <span
          className={`${base} animate-pulse border-burgundy bg-amber-300`}
        />
      );
    case "rejected":
      return <span className={`${base} border-burgundy bg-burgundy/30`} />;
    case "future":
      return <span className={`${base} border-ink-300 bg-white`} />;
  }
}

function formatStepStatus(step: TimelineStep, words: Words, locale?: string): string {
  switch (step.state) {
    case "done":
      return step.at
        ? `✓ ${formatDutchDay(step.at, { day: "numeric", month: "short" }, locale)}`
        : "✓";
    case "current":
      return `⏳ ${words.waiting}`;
    case "rejected":
      return `✗ ${words.sentBack}`;
    case "future":
      return `○ ${words.later}`;
  }
}
