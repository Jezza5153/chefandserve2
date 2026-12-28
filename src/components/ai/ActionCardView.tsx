"use client";

import { useEffect, useId, useRef, useState } from "react";

import { MAX_DRAFT_CHARS, MAX_SUBJECT_CHARS } from "@/lib/ai/chat-view";
import type { CardItem } from "@/lib/ai/runtime/action-card";
import { whenTicked } from "@/lib/ai/runtime/card-words";
import type { ActionView } from "@/lib/ai/runtime/store";
import { formatEuro } from "@/lib/hours-labels";

type Draft = { text: string; subject?: string };

const button = "min-h-11 rounded-md px-4 py-2 text-sm disabled:opacity-50 sm:min-h-9";
const dark = `${button} bg-ink-900 text-white`;
const light = `${button} border border-ink-300 bg-white text-ink-700`;
/** 16 px: a phone zooms in on a field with smaller text. */
const field = "mt-1 block w-full rounded-md border border-ink-300 bg-white px-3 py-2 text-base text-ink-900";

/** One action that waits for a yes: what happens, to whom, and the whole text that goes out. */
export function ActionCardView({
  action,
  busy,
  onDecide,
  onChange,
}: {
  action: ActionView;
  busy: boolean;
  /** `sure`: the yes of the second step. `leaveOut`: the lines without a tick, by their place on the card. */
  onDecide: (decision: "approve" | "cancel", sure?: boolean, leaveOut?: number[]) => void;
  /** Put another text on the card. Gives back what went wrong, or null. */
  onChange: (draft: Draft) => Promise<string | null>;
}) {
  const { card, status, outcome, version, draft } = action;
  /** The ticks count for the lines they were taken from, also when the text on the card changes. */
  const lines = JSON.stringify(card.items);
  const [unticked, setUnticked] = useState<{ lines: string | undefined; places: number[] }>({ lines, places: [] });
  const leaveOut = unticked.lines === lines ? unticked.places : [];
  const { yes, sure, recipients, goes, total } = whenTicked(action, leaveOut);
  const nothing = card.items !== undefined && goes.length === 0;
  const financial = card.risk === "financial";
  /** The card for which the second step is open. With another text on it the first step comes back. */
  const [asking, setAsking] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const section = useRef<HTMLElement>(null);
  const title = useId();
  const secondStep = useRef<HTMLDivElement>(null);
  const askedAt = useRef(0);
  // Its question pushes the buttons down, out of a small window.
  useEffect(() => secondStep.current?.scrollIntoView({ block: "nearest" }), [asking]);
  // The button that was used goes away, so the keyboard goes on from the card.
  const stay = () => section.current?.focus();

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-labelledby={title}
      className={`rounded-lg border p-3 text-left text-sm text-ink-900 outline-none focus-visible:ring-2 focus-visible:ring-burgundy ${
        financial ? "border-red-300 bg-red-50" : "border-amber-300 bg-amber-50"
      }`}
    >
      {financial ? (
        <span className="mb-1 inline-block rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-800">
          Financieel
        </span>
      ) : null}
      <p id={title} className="break-words font-medium">
        {card.title}
      </p>
      {card.lines.length > 0 ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {card.lines.map(({ label, value }, i) => (
            <div key={i} className="contents">
              <dt className="text-ink-600">{label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {card.items ? (
        <Items
          items={card.items}
          total={total}
          leaveOut={leaveOut}
          disabled={busy || status !== "pending"}
          onTick={(place, on) => {
            setUnticked({ lines, places: on ? leaveOut.filter((p) => p !== place) : [...leaveOut, place] });
            setAsking(null);
          }}
        />
      ) : null}
      {recipients.length > 0 ? (
        <div className="mt-2">
          <p className="text-ink-600">Krijgt bericht</p>
          <ul className="max-h-40 overflow-y-auto">
            {recipients.map((recipient) => (
              <li key={recipient} className="break-words">
                {recipient}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {editing && draft ? (
        <DraftForm
          draft={draft}
          onSave={onChange}
          onDone={() => {
            setEditing(false);
            stay();
          }}
        />
      ) : card.text ? (
        <p className="mt-2 whitespace-pre-wrap break-words rounded-md border border-ink-200 bg-white p-2">{card.text}</p>
      ) : null}
      {action.changed ? <p className="mt-1 text-ink-600">Deze tekst heb je zelf aangepast.</p> : null}
      {card.warning ? <p className="mt-2 font-medium">{card.warning}</p> : null}
      {status === "pending" ? <p className="mt-2 text-ink-600">{action.after}</p> : null}
      {status !== "pending" ? (
        <p className="mt-2 text-ink-600">{outcome}</p>
      ) : editing ? null : sure && asking === version ? (
        <>
          <p className="mt-3 font-medium">{sure.question}</p>
          <div ref={secondStep} className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              // The second half of a double click on the first button is not a second yes.
              onClick={() => Date.now() - askedAt.current > 600 && onDecide("approve", true, leaveOut)}
              disabled={busy || nothing}
              className={`${button} bg-red-800 text-white`}
            >
              {sure.yes}
            </button>
            <button
              type="button"
              onClick={() => {
                setAsking(null);
                stay();
              }}
              className={light}
            >
              Terug
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                if (!sure) return onDecide("approve", false, leaveOut);
                askedAt.current = Date.now();
                setAsking(version);
                stay();
              }}
              disabled={busy || nothing}
              className={dark}
            >
              {yes}
            </button>
            {draft ? (
              <button type="button" onClick={() => setEditing(true)} disabled={busy} className={light}>
                Tekst aanpassen
              </button>
            ) : null}
            <button type="button" onClick={() => onDecide("cancel")} disabled={busy} className={light}>
              Niet doen
            </button>
          </div>
          {action.until ? <p className="mt-2 text-xs text-ink-600">Je kunt dit goedkeuren tot {action.until}.</p> : null}
        </>
      )}
    </section>
  );
}

/** Several things on one card. What cannot be done stands there from the start, with the reason and without a tick. */
function Items({
  items,
  total,
  leaveOut,
  disabled,
  onTick,
}: {
  items: CardItem[];
  total: string | null;
  leaveOut: number[];
  disabled: boolean;
  onTick: (place: number, on: boolean) => void;
}) {
  const lines = items.map((item, place) => ({ ...item, place }));
  const cannot = lines.filter(({ leftOut }) => leftOut);
  return (
    <div className="mt-2">
      <ul className="max-h-72 divide-y divide-ink-200 overflow-y-auto">
        {lines
          .filter(({ leftOut }) => !leftOut)
          .map(({ label, amountCents, place }) => (
            <li key={place}>
              <label className="flex min-h-11 items-center gap-3 py-1 sm:min-h-9">
                <input
                  type="checkbox"
                  checked={!leaveOut.includes(place)}
                  onChange={(e) => onTick(place, e.target.checked)}
                  disabled={disabled}
                  className="h-5 w-5 shrink-0"
                />
                <span className="min-w-0 flex-1 break-words">{label}</span>
                {amountCents !== undefined ? <span className="shrink-0 tabular-nums">{formatEuro(amountCents)}</span> : null}
              </label>
            </li>
          ))}
      </ul>
      {total ? <p className="mt-1 text-right font-medium">Samen: {total}</p> : null}
      {cannot.length > 0 ? (
        <>
          <p className="mt-2 text-ink-600">Dit kan nu niet, en gebeurt ook niet:</p>
          <ul className="list-disc pl-5">
            {cannot.map(({ label, leftOut, place }) => (
              <li key={place} className="break-words">
                {label}: {leftOut}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** Nothing is sent here: the server makes a new card with this text, and that one still needs a yes. */
function DraftForm({
  draft,
  onSave,
  onDone,
}: {
  draft: Draft;
  onSave: (draft: Draft) => Promise<string | null>;
  onDone: () => void;
}) {
  const [text, setText] = useState(draft.text);
  const [subject, setSubject] = useState(draft.subject);
  const [saving, setSaving] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);

  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        const failed = await onSave({ text, ...(subject !== undefined && { subject }) });
        setSaving(false);
        setWrong(failed);
        if (failed === null) onDone();
      }}
    >
      {subject !== undefined ? (
        <label className="block text-ink-700">
          Onderwerp
          <input value={subject} onChange={(e) => setSubject(e.target.value)} required maxLength={MAX_SUBJECT_CHARS} className={field} />
        </label>
      ) : null}
      <label className="block text-ink-700">
        Tekst
        <textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          required
          maxLength={MAX_DRAFT_CHARS}
          rows={8}
          className={field}
        />
      </label>
      <div role="alert">{wrong ? <p className="text-red-700">{wrong}</p> : null}</div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving || !text.trim()} className={dark}>
          {saving ? "Bezig…" : "Bewaar tekst"}
        </button>
        <button type="button" onClick={onDone} disabled={saving} className={light}>
          Niet aanpassen
        </button>
      </div>
    </form>
  );
}
