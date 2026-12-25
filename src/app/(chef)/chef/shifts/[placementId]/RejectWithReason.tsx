"use client";

import { useState } from "react";

import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";
import { useT } from "@/lib/i18n/LocaleProvider";
import { REJECT_REASONS } from "@/lib/reject-reasons";

/**
 * RejectWithReason — small toggle-reveal so chef can add a reason when
 * declining. Reason is optional but helps the owner match better next time.
 */
type Props = {
  placementId: string;
  /** The offer this is an answer to. */
  proposedAt: string;
  respondAction: (formData: FormData) => Promise<void> | void;
};

export function RejectWithReason({ placementId, proposedAt, respondAction }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-11 rounded-full border border-red-300 bg-white px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-red-700 hover:bg-red-50"
      >
        {t.shiftDetail.decline.button}
      </button>
    );
  }
  return (
    <TypedForm action={respondAction} className="w-full max-w-md space-y-3">
      <input type="hidden" name="placementId" value={placementId} />
      <input type="hidden" name="decision" value="rejected" />
      <input type="hidden" name="proposedAt" value={proposedAt} />
      <fieldset>
        <legend className="mb-1.5 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
          {t.shiftDetail.decline.reasonPrompt}
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {REJECT_REASONS.map((v) => (
            <label key={v} className="cursor-pointer">
              <input type="radio" name="declineReason" value={v} className="peer sr-only" />
              <span className="inline-flex min-h-11 items-center rounded-full border border-ink-200 bg-white px-4 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-600 hover:border-burgundy peer-checked:border-burgundy peer-checked:bg-burgundy peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-burgundy">
                {t.shiftDetail.decline.reasons[v]}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block">
        <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
          {t.shiftDetail.decline.explanationLabel}
        </span>
        <textarea
          name="rejectionReason"
          rows={3}
          placeholder={t.shiftDetail.decline.explanationPlaceholder}
          className={`${fieldClass} placeholder-ink-500`}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <SubmitButton
          busyText={t.common.busy}
          className="rounded-full bg-red-700 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-red-800"
        >
          {t.shiftDetail.decline.confirmButton}
        </SubmitButton>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="min-h-11 rounded-full border border-ink-200 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 hover:bg-bg-gray"
        >
          {t.shiftDetail.decline.abort}
        </button>
      </div>
    </TypedForm>
  );
}
