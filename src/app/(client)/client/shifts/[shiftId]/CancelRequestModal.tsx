"use client";

/**
 * CancelRequestModal — klant requests cancellation of an existing shift
 * (PR-KLANT-2). A cancel is a REQUEST, not an instant action: a chef is
 * already committed, so Chef & Serve contacts the klant + chef. Reason is
 * required (it helps both sides).
 *
 * With `cost` the klant reads what cancelling costs, and the form sends along what it showed. When
 * that is no longer right nothing is sent: the form stays filled in and shows the new costs.
 */

import { useRef, useState } from "react";

import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";

export type CancelCost = {
  /** What it costs now, in words. */
  text: string;
  rule: string;
  confirms: string;
  termsPath: string;
  percent: number | null;
  cents: number | null;
  send: AnswerAction;
};

export function CancelRequestModal({
  action,
  hasOpenRequest,
  cost,
}: {
  action: (formData: FormData) => Promise<void> | void;
  hasOpenRequest: boolean;
  cost?: CancelCost | null;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  if (hasOpenRequest) {
    return (
      <span className="rounded-full border border-ink-200 bg-white px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-ink-400">
        Annulering al aangevraagd
      </span>
    );
  }

  const box = "mt-3 w-full rounded-lg border border-red-200 bg-red-50/40 p-4";
  const fields = (
    <>
      <input type="hidden" name="kind" value="cancel" />
      <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
        Annulering aanvragen
      </p>
      <p className="mt-1 text-xs text-ink-700">
        Wij willen graag begrijpen waarom — dat helpt ons én de chef.
      </p>

      <label className="mt-3 block">
        <span className="mb-1 block text-xs text-ink-500">
          Reden (verplicht, min 5 tekens)
        </span>
        <textarea
          name="reason"
          rows={3}
          required
          minLength={5}
          placeholder="Bijv. ‘evenement geannuleerd’ of ‘toch geen extra capaciteit nodig’"
          className={`${fieldClass} placeholder-ink-500`}
        />
      </label>

      {cost ? (
        <div className="mt-3 rounded border border-ink-200 bg-white p-3 text-sm text-ink-900">
          <input type="hidden" name="shownPercent" value={cost.percent ?? ""} />
          <input type="hidden" name="shownCents" value={cost.cents ?? ""} />
          <p className="font-medium">{cost.text}</p>
          <p className="mt-2 text-xs text-ink-700">
            De regel: {cost.rule}{" "}
            <a href={cost.termsPath} target="_blank" className="text-burgundy hover:underline">
              Algemene voorwaarden
            </a>
          </p>
          <p className="mt-2 text-xs text-ink-700">{cost.confirms}</p>
        </div>
      ) : null}

      <p className="mt-2 text-xs text-ink-500">
        Na het versturen neemt Chef &amp; Serve contact met je op. Tot die tijd
        gaat de shift gewoon door.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <SubmitButton className="max-w-full rounded-full bg-red-700 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-red-800">
          Annuleringsverzoek versturen
        </SubmitButton>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            opener.current?.focus();
          }}
          className="min-h-11 rounded-full border border-ink-200 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 hover:bg-bg-gray"
        >
          Terug, niet annuleren
        </button>
      </div>
    </>
  );

  return (
    <>
      <button
        ref={opener}
        type="button"
        aria-expanded={open}
        aria-controls="cancel-request-form"
        onClick={() => setOpen((v) => !v)}
        className="min-h-11 rounded-full border border-red-300 bg-white px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-red-700 hover:bg-red-50"
      >
        Annulering aanvragen
      </button>

      <div id="cancel-request-form" hidden={!open} className={box}>
        {cost ? (
          <AnswerForm action={cost.send}>{fields}</AnswerForm>
        ) : (
          <TypedForm action={action}>{fields}</TypedForm>
        )}
      </div>
    </>
  );
}
