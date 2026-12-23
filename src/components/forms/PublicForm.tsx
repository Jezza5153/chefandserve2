"use client";

/**
 * The form on the public pages: staff request, chef sign-up and contact.
 *
 * Text in a field is 16 px: below that an iPhone zooms in on every field.
 */
import { useEffect, useId, useMemo, useState, useTransition } from "react";

import type { Origin } from "@/lib/db/schema";
import { sendForm, type SubmitResult } from "@/lib/forms/send";
import type { FieldDTO, FormDTO, FormSubmitValue } from "@/lib/forms/types";
import { validateForm } from "@/lib/forms/validation";
import { visitOrigin } from "@/lib/origin";
import { site } from "@/lib/site";

type Tone = "light" | "dark";

const LOOK = {
  light: {
    box: "rounded-lg border border-ink-200 bg-white p-6",
    grid: "grid gap-4",
    wide: "",
    label: "block font-ui text-sm font-medium text-ink-800",
    control:
      "mt-1.5 w-full rounded border border-ink-500 bg-white px-3 py-2 text-base text-ink-900 placeholder-ink-600 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy",
    choice: "mt-2 flex items-center gap-2 text-base text-ink-800",
    text: "text-sm text-ink-700",
    star: "text-burgundy",
    error: "mt-1 text-sm text-red-700",
    alert: "mt-5 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-3 text-sm text-burgundy",
    link: "text-burgundy underline underline-offset-4",
    button: "w-full bg-burgundy text-white hover:bg-burgundy-900",
    done: "rounded-lg border border-emerald-200 bg-emerald-50 p-6 text-center text-emerald-900",
  },
  dark: {
    box: "",
    grid: "grid gap-4 md:grid-cols-2",
    wide: "md:col-span-2",
    label: "block font-ui text-xs uppercase tracking-[0.18em] text-cream",
    control:
      "mt-2 w-full rounded border border-white/50 bg-white/5 px-4 py-3 text-base text-white placeholder-white/60 focus:border-cream focus:outline-none focus:ring-1 focus:ring-cream",
    choice: "mt-2 flex items-center gap-2 text-base text-white",
    text: "text-sm text-white/80",
    star: "text-cream",
    error: "mt-1 text-sm text-cream",
    alert: "mt-5 rounded border border-cream/40 bg-white/5 px-4 py-3 text-sm text-cream",
    link: "text-white underline underline-offset-4",
    button: "bg-white text-ink-900 hover:bg-cream",
    done: "rounded border border-cream/30 bg-white/5 p-8 text-center text-white",
  },
} as const;

const AUTOCOMPLETE: Record<string, string> = {
  full_name: "name",
  name: "name",
  company: "organization",
  email: "email",
  phone: "tel",
  city: "address-level2",
};

const INPUT_TYPE: Partial<Record<FieldDTO["type"], string>> = {
  email: "email",
  phone: "tel",
  date: "date",
  number: "number",
};

const PHONE_LINK = `tel:${site.phone}`;

export function PublicForm({
  form,
  send,
  submitLabel,
  privacyNote,
  doneTitle,
  doneText,
  tone = "light",
}: {
  form: FormDTO;
  /** `origin` is not an answer: it goes beside the values and never into them. */
  send: (values: Record<string, FormSubmitValue>, origin: Origin | null) => Promise<SubmitResult>;
  submitLabel: string;
  /** Comes before the link to the privacy statement. */
  privacyNote: string;
  doneTitle: string;
  doneText: string;
  tone?: Tone;
}) {
  const look = LOOK[tone];
  const uid = useId();
  const fields = useMemo(() => form.sections.flatMap((s) => s.fields), [form]);
  const [values, setValues] = useState<Record<string, FormSubmitValue>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, null])),
  );
  const [hp, setHp] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ text: string; call?: boolean } | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  // An object, so that asking for the same field twice moves the cursor twice.
  const [focus, setFocus] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (focus) document.getElementById(focus.id)?.focus();
  }, [focus]);

  function setValue(key: string, value: FormSubmitValue) {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => {
      const rest = { ...e };
      delete rest[key];
      return rest;
    });
  }

  function showErrors(found: Record<string, string>) {
    const wrong = fields.filter((f) => found[f.key]);
    setErrors(found);
    if (!wrong[0]) {
      // The office changed the form while this page was open.
      setProblem({
        text: "Nog niet verstuurd: het formulier is intussen aangepast. Kopieer eerst de ingevulde tekst en vernieuw dan de pagina.",
        call: true,
      });
      return;
    }
    setProblem({ text: `Nog niet verstuurd. Controleer: ${wrong.map((f) => f.label).join(", ")}.` });
    setFocus({ id: `${uid}-${wrong[0].key}` });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    setProblem(null);
    const found = validateForm(fields, values);
    if (Object.keys(found).length > 0) return showErrors(found);
    start(async () => {
      const outcome = await sendForm(() => send({ ...values, __hp: hp }, visitOrigin()));
      if (outcome.done) {
        setDone(true);
        setFocus({ id: `${uid}-done` });
      } else if ("fieldErrors" in outcome) {
        showErrors(outcome.fieldErrors);
      } else {
        setProblem({ text: outcome.message, call: true });
      }
    });
  }

  if (done) {
    return (
      <div role="status" className={look.done}>
        <h2 id={`${uid}-done`} tabIndex={-1} className="font-serif text-xl focus:outline-none md:text-2xl">
          {doneTitle}
        </h2>
        <p className="mt-3 text-base">Wat gebeurt er nu? {doneText}</p>
        <p className="mt-3 text-base">
          Haast? Bel{" "}
          <a href={PHONE_LINK} className="underline underline-offset-4">
            {site.phoneDisplay}
          </a>
          .
        </p>
      </div>
    );
  }

  return (
    <form noValidate onSubmit={submit} className={look.box}>
      {/* Without scripts the button only empties the form, and that looks as if it was sent. */}
      <noscript>
        <div className="mb-5">
          <FormMessage
            call
            tone={tone}
            text="Dit formulier werkt alleen als JavaScript aan staat. Zet dat aan in de browser en open de pagina opnieuw."
          />
        </div>
      </noscript>
      {fields.some((f) => f.required) ? (
        <p className={`mb-4 ${look.text}`}>Velden met een * zijn verplicht.</p>
      ) : null}
      <div className={look.grid}>
        {fields.map((f) => (
          <div key={f.id} className={(["textarea", "select"].includes(f.type) && look.wide) || undefined}>
            <PublicField
              field={f}
              id={`${uid}-${f.key}`}
              value={values[f.key] ?? null}
              error={errors[f.key]}
              onChange={(v) => setValue(f.key, v)}
              tone={tone}
            />
          </div>
        ))}
      </div>
      {/* honeypot — hidden from humans */}
      <input
        type="text"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        value={hp}
        onChange={(e) => setHp(e.target.value)}
        className="absolute left-[-9999px] h-0 w-0 opacity-0"
      />
      {/* Always there: a screen reader only announces what appears inside a region it knows. */}
      <div role="alert">{problem ? <FormMessage {...problem} tone={tone} /> : null}</div>
      <button
        type="submit"
        disabled={pending}
        className={`mt-5 rounded-full px-6 py-3 font-ui text-[13px] font-medium uppercase tracking-[0.14em] transition-colors disabled:opacity-50 ${look.button}`}
      >
        {pending ? "Versturen…" : submitLabel}
      </button>
      <p className={`mt-3 ${look.text}`}>
        {privacyNote} Lees hoe in ons{" "}
        {/* A new tab, so that what is typed stays. */}
        <a href="/privacybeleid" target="_blank" rel="noopener" className={look.link}>
          privacybeleid
        </a>
        .
      </p>
    </form>
  );
}

/** What went wrong and, when trying again may not help, the number to call. */
export function FormMessage({
  text,
  call,
  tone = "light",
}: {
  text: string;
  call?: boolean;
  tone?: Tone;
}) {
  return (
    <p className={LOOK[tone].alert}>
      {text}
      {call ? (
        <>
          {" "}
          Lukt het niet? Bel{" "}
          <a href={PHONE_LINK} className="whitespace-nowrap font-medium underline underline-offset-4">
            {site.phoneDisplay}
          </a>
          .
        </>
      ) : null}
    </p>
  );
}

export function PublicField({
  field,
  id,
  value,
  error,
  onChange,
  tone = "light",
}: {
  field: FieldDTO;
  id: string;
  value: FormSubmitValue;
  error?: string;
  onChange: (value: FormSubmitValue) => void;
  tone?: Tone;
}) {
  const look = LOOK[tone];
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy =
    [field.helpText ? helpId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  const star = field.required ? (
    <span aria-hidden="true" className={look.star}>
      {" "}
      *
    </span>
  ) : null;
  const help = field.helpText ? (
    <p id={helpId} className={`mt-1 ${look.text}`}>
      {field.helpText}
    </p>
  ) : null;
  const problem = error ? (
    <p id={errorId} className={look.error}>
      {error}
    </p>
  ) : null;

  if (field.type === "heading") {
    return (
      <>
        <p className="font-serif text-lg">{field.label}</p>
        {help}
      </>
    );
  }

  if (field.type === "checkbox") {
    return (
      <>
        <label htmlFor={id} className={look.choice}>
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            required={field.required}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(e) => onChange(e.target.checked)}
            className="h-5 w-5"
          />
          <span>
            {field.label}
            {star}
          </span>
        </label>
        {help}
        {problem}
      </>
    );
  }

  if (field.type === "boolean" || field.type === "multiselect") {
    const many = field.type === "multiselect";
    const chosen = Array.isArray(value) ? value : [];
    const options = many
      ? (field.options ?? []).map((o) => ({
          label: o.label,
          checked: chosen.includes(o.value),
          next: chosen.includes(o.value) ? chosen.filter((v) => v !== o.value) : [...chosen, o.value],
        }))
      : [
          { label: "Ja", checked: value === true, next: true },
          { label: "Nee", checked: value === false, next: false },
        ];
    return (
      <fieldset id={id} tabIndex={-1} aria-describedby={describedBy} className="focus:outline-none">
        <legend className={look.label}>
          {field.label}
          {/* Read out here: a group cannot be marked as required. */}
          {field.required ? <span className={look.star}> *</span> : null}
        </legend>
        {help}
        {options.map((o) => (
          <label key={o.label} className={look.choice}>
            <input
              type={many ? "checkbox" : "radio"}
              name={many ? undefined : id}
              checked={o.checked}
              onChange={() => onChange(o.next)}
              className="h-5 w-5"
            />
            {o.label}
          </label>
        ))}
        {problem}
      </fieldset>
    );
  }

  const text = value === null || value === undefined ? "" : String(value);
  const control = {
    id,
    value: text,
    required: field.required,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy,
    className: look.control,
  };
  return (
    <>
      <label htmlFor={id} className={look.label}>
        {field.label}
        {star}
      </label>
      {help}
      {field.type === "select" ? (
        <select {...control} onChange={(e) => onChange(e.target.value || null)}>
          <option value="" className="text-ink-900">
            Maak een keuze
          </option>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value} className="text-ink-900">
              {o.label}
            </option>
          ))}
        </select>
      ) : field.type === "textarea" ? (
        <textarea
          {...control}
          rows={4}
          placeholder={field.placeholder ?? undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          {...control}
          type={INPUT_TYPE[field.type] ?? "text"}
          inputMode={field.type === "number" ? "numeric" : undefined}
          min={field.type === "number" ? (field.validation?.min ?? 1) : undefined}
          autoComplete={AUTOCOMPLETE[field.key]}
          placeholder={field.placeholder ?? undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {problem}
    </>
  );
}
