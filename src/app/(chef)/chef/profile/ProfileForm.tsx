"use client";

/**
 * ProfileForm — chef's directly-editable fields.
 *
 * Phone · city · transport · languages (comma-separated) · specialties · segments (checkboxes).
 *
 * What cannot be saved stays in the fields, with the reason under them.
 */

import { useState } from "react";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { useT } from "@/lib/i18n/LocaleProvider";
import { LONGEST } from "@/lib/profile-limits";

/** Segment enum values (server-validated); labels come from the dict. */
const SEGMENT_VALUES = [
  "casual",
  "fine_dining",
  "hotel",
  "banqueting",
  "catering",
  "event",
  "corporate",
  "michelin",
] as const;

type Props = {
  chef: {
    phone: string | null;
    city: string | null;
    transportMode: string | null;
    languages: string[] | null;
    specialties: string | null;
    segments: readonly string[];
  };
  /** Answers why nothing was saved. */
  saveAction: (formData: FormData) => Promise<string | null>;
};

export function ProfileForm({ chef, saveAction }: Props) {
  const t = useT();
  const [segments, setSegments] = useState<string[]>([...(chef.segments ?? [])]);

  function toggle(v: string) {
    setSegments((prev) =>
      prev.includes(v) ? prev.filter((s) => s !== v) : [...prev, v],
    );
  }

  return (
    <section className="mt-10">
      <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {t.profileForm.directHeading}
      </h2>
      <p className="mt-1 text-xs text-ink-500">{t.profileForm.directIntro}</p>

      <AnswerForm action={(_previous, formData) => saveAction(formData)} className="mt-4 space-y-4">
        <label className="block">
          <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.profileForm.phone}
          </span>
          <input
            type="tel"
            name="phone"
            maxLength={LONGEST.phone}
            defaultValue={chef.phone ?? ""}
            placeholder="06 …"
            className={`${fieldClass} placeholder-ink-500`}
          />
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.profileForm.city}
          </span>
          <input
            type="text"
            name="city"
            maxLength={LONGEST.city}
            defaultValue={chef.city ?? ""}
            placeholder="Amsterdam"
            className={`${fieldClass} placeholder-ink-500`}
          />
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.profileForm.transport}
          </span>
          <select name="transportMode" defaultValue={chef.transportMode ?? ""} className={fieldClass}>
            <option value="">{t.profileForm.transportChoose}</option>
            {Object.entries(t.profileForm.transportOpts).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.profileForm.languages}
          </span>
          <input
            type="text"
            name="languages"
            maxLength={LONGEST.languages}
            defaultValue={chef.languages?.join(", ") ?? ""}
            placeholder="nl, en, fr"
            className={`${fieldClass} placeholder-ink-500`}
          />
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.profileForm.specialties}
          </span>
          <textarea
            name="specialties"
            maxLength={LONGEST.text}
            rows={3}
            defaultValue={chef.specialties ?? ""}
            placeholder={t.profileForm.specialtiesPlaceholder}
            className={`${fieldClass} placeholder-ink-500`}
          />
        </label>

        <div>
          <p className="mb-2 font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.profileForm.segmentsLabel}
          </p>
          <div className="flex flex-wrap gap-2">
            {SEGMENT_VALUES.map((value) => {
              const checked = segments.includes(value);
              return (
                <label
                  key={value}
                  className={`cursor-pointer rounded-full px-3 py-1.5 text-sm transition-colors ${
                    checked
                      ? "bg-burgundy text-white"
                      : "border border-ink-200 bg-white text-ink-700 hover:border-burgundy/40"
                  }`}
                >
                  <input
                    type="checkbox"
                    name="segments"
                    value={value}
                    checked={checked}
                    onChange={() => toggle(value)}
                    className="sr-only"
                  />
                  {t.profileForm.segments[value]}
                </label>
              );
            })}
          </div>
        </div>

        <SubmitButton
          busyText={t.common.busy}
          className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
        >
          {t.profileForm.save}
        </SubmitButton>
      </AnswerForm>
    </section>
  );
}
