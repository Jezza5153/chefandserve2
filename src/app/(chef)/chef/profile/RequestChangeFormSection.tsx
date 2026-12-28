"use client";

/**
 * RequestChangeFormSection — UI for the four "vraag wijziging aan" fields:
 *   - Uurtarief (min/max amount)
 *   - Vakniveau (dropdown)
 *   - Naam (text)
 *   - E-mailadres (email)
 *
 * Each "Verzoek wijziging" button opens a small inline form. Submits to the
 * server action with `field` + `proposed`/`hourlyRateMin`/`hourlyRateMax`
 * + `reason`. A refused request keeps what was typed and says why.
 */

import { useState } from "react";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { fieldClass, MoneyInput } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { formatEuro } from "@/lib/hours-labels";
import { roleIn } from "@/lib/i18n/in-words";
import { fill } from "@/lib/i18n/locales";
import { useT } from "@/lib/i18n/LocaleProvider";
import { LONGEST } from "@/lib/profile-limits";

/** Vakniveau enum values (server-validated); labels come from the dict. */
const VAKNIVEAU_VALUES = [
  "keukenhulp",
  "commis",
  "chef_de_partie",
  "sous_chef",
  "chef_de_cuisine",
  "executive_chef",
  "patissier",
] as const;

type Props = {
  chef: {
    fullName: string;
    email: string | null;
    vakniveau: string | null;
    hourlyRateMinCents: number | null;
    hourlyRateMaxCents: number | null;
  };
  /** Answers why a request is refused. */
  requestAction: (formData: FormData) => Promise<string | null>;
};

const inputCls = `${fieldClass} min-h-11`;

type Field = "fullName" | "email" | "vakniveau" | "hourlyRate" | null;

export function RequestChangeFormSection({ chef, requestAction }: Props) {
  const t = useT();
  const [open, setOpen] = useState<Field>(null);
  return (
    <section className="mt-10 rounded-lg border border-burgundy/20 bg-burgundy/5 p-5">
      <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {t.profileForm.requestHeading}
      </h2>
      <p className="mt-1 text-xs text-ink-700">{t.profileForm.requestIntro}</p>

      <ul className="mt-4 space-y-3">
        <Row
          label={t.profile.field.fullName}
          current={chef.fullName}
          onOpen={() => setOpen("fullName")}
        />
        <Row
          label={t.profile.field.email}
          current={chef.email ?? "—"}
          onOpen={() => setOpen("email")}
        />
        <Row
          label={t.profile.field.vakniveau}
          current={chef.vakniveau ? roleIn(t, chef.vakniveau) : "—"}
          onOpen={() => setOpen("vakniveau")}
        />
        <Row
          label={t.profile.field.hourlyRate}
          current={[chef.hourlyRateMinCents, chef.hourlyRateMaxCents].map((c) => (c ? formatEuro(c) : "—")).join(" – ")}
          onOpen={() => setOpen("hourlyRate")}
        />
      </ul>

      {open !== null ? (
        <AnswerForm
          key={open}
          action={(_previous, formData) => requestAction(formData)}
          className="mt-4 space-y-3 rounded-lg border border-ink-200 bg-white p-4"
        >
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {fill(t.profileForm.changeFor, { field: t.profile.field[open] })}
          </p>

          {open === "hourlyRate" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs text-ink-500">
                  {t.profileForm.rateMin}
                </span>
                <MoneyInput name="hourlyRateMin" cents={chef.hourlyRateMinCents} required className="min-h-11 font-mono" />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-ink-500">
                  {t.profileForm.rateMax}
                </span>
                <MoneyInput name="hourlyRateMax" cents={chef.hourlyRateMaxCents} required className="min-h-11 font-mono" />
              </label>
            </div>
          ) : open === "vakniveau" ? (
            <label className="block">
              <span className="mb-1 block text-xs text-ink-500">{t.profileForm.newLevel}</span>
              <select
                name="proposed"
                required
                defaultValue={chef.vakniveau ?? ""}
                className={inputCls}
              >
                <option value="" disabled>
                  {t.profileForm.chooseLevel}
                </option>
                {VAKNIVEAU_VALUES.map((value) => (
                  <option key={value} value={value}>
                    {t.profileForm.vakniveau[value]}
                  </option>
                ))}
              </select>
            </label>
          ) : open === "email" ? (
            <label className="block">
              <span className="mb-1 block text-xs text-ink-500">{t.profileForm.newEmail}</span>
              <input
                type="email"
                name="proposed"
                maxLength={LONGEST.email}
                required
                defaultValue={chef.email ?? ""}
                className={inputCls}
              />
            </label>
          ) : (
            <label className="block">
              <span className="mb-1 block text-xs text-ink-500">{t.profileForm.newName}</span>
              <input
                type="text"
                name="proposed"
                maxLength={LONGEST.name}
                required
                defaultValue={chef.fullName}
                className={inputCls}
              />
            </label>
          )}

          <label className="block">
            <span className="mb-1 block text-xs text-ink-500">{t.profileForm.reasonLabel}</span>
            <textarea
              name="reason"
              rows={3}
              required
              minLength={5}
              maxLength={LONGEST.reason}
              placeholder={t.profileForm.reasonPlaceholder}
              className={`${inputCls} placeholder-ink-500`}
            />
          </label>

          <div className="flex flex-wrap gap-2">
            <SubmitButton
              busyText={t.common.busy}
              className="rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
            >
              {t.profileForm.submit}
            </SubmitButton>
            <button
              type="button"
              onClick={() => setOpen(null)}
              className="rounded-full border border-ink-200 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 hover:bg-bg-gray"
            >
              {t.profileForm.abort}
            </button>
          </div>
          <input type="hidden" name="field" value={open} />
        </AnswerForm>
      ) : null}
    </section>
  );
}

function Row({
  label,
  current,
  onOpen,
}: {
  label: string;
  current: string;
  onOpen: () => void;
}) {
  const t = useT();
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded border border-ink-200 bg-white px-4 py-3">
      <div className="min-w-0">
        <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
          {label}
        </p>
        <p className="break-words text-sm text-ink-900">{current}</p>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="rounded-full border border-burgundy/40 bg-white px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5"
      >
        {t.profileForm.requestButton}
      </button>
    </li>
  );
}
