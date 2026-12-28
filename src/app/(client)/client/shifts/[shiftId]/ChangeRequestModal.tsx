"use client";

/**
 * ChangeRequestModal — klant requests a change to an existing shift
 * (PR-KLANT-2). Inline expanding panel (not a true overlay). Posts kind='change' + topic + reason.
 *
 * Copy never implies the change is automatic — chefs are committed, so this
 * is a request Chef & Serve coordinates.
 */

import { useRef, useState } from "react";

import { btnClass, fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";
import { SHIFT_CHANGE_TOPICS } from "@/lib/client-shift-labels";

export function ChangeRequestModal({
  action,
  hasOpenRequest,
}: {
  action: (formData: FormData) => Promise<void> | void;
  hasOpenRequest: boolean;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  if (hasOpenRequest) {
    return (
      <span className="rounded-full border border-ink-200 bg-white px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-ink-400">
        Wijziging al aangevraagd
      </span>
    );
  }

  return (
    <>
      <button
        ref={opener}
        type="button"
        aria-expanded={open}
        aria-controls="change-request-form"
        onClick={() => setOpen((v) => !v)}
        className="min-h-11 rounded-full border border-burgundy/40 bg-white px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5"
      >
        Wijziging aanvragen
      </button>

      <div
        id="change-request-form"
        hidden={!open}
        className="mt-3 w-full rounded-lg border border-ink-200 bg-white p-4"
      >
        <TypedForm action={action}>
          <input type="hidden" name="kind" value="change" />
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            Wat wil je wijzigen?
          </p>
          <div className="mt-2">
            {Object.entries(SHIFT_CHANGE_TOPICS).map(([value, label], i) => (
              <label key={value} className="flex min-h-11 items-center gap-2 text-sm text-ink-900">
                <input
                  type="radio"
                  name="topic"
                  value={value}
                  defaultChecked={i === 0}
                  className="accent-burgundy"
                />
                {label}
              </label>
            ))}
          </div>

          <label className="mt-3 block">
            <span className="mb-1 block text-xs text-ink-500">
              Reden / context (min 5 tekens)
            </span>
            <textarea
              name="reason"
              rows={3}
              required
              minLength={5}
              placeholder="Bijv. ‘evenement verschoven naar zaterdag’ of ‘we hebben 2 koks nodig i.p.v. 1’"
              className={`${fieldClass} placeholder-ink-500`}
            />
          </label>

          <p className="mt-2 text-xs text-ink-500">
            Wij koppelen z.s.m. terug. De chef is al ingepland, dus we stemmen
            de wijziging samen af.
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            <SubmitButton className={btnClass}>Verzoek versturen</SubmitButton>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                opener.current?.focus();
              }}
              className="min-h-11 rounded-full border border-ink-200 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 hover:bg-bg-gray"
            >
              Terug, niets wijzigen
            </button>
          </div>
        </TypedForm>
      </div>
    </>
  );
}
