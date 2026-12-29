import type { ReactNode } from "react";

import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { btnClass, Checkbox, FormField, Input, Select } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { clearBox, DATE_FROM_COPY, PAPERS, REASON_FIELD, REASONS, type PaperField, type PaperOnScreen } from "@/lib/domain/chef-papers-edit";
import type { FieldOption } from "@/lib/forms/types";

/**
 * What a chef cannot be planned or paid without, for the office to fill in. A number never comes back to
 * the screen: only its end does. `savePapers` stays in page.tsx (it closes over the route `id`); every
 * check is in `saveChefPapers`.
 */
export function PapersForm({
  papers,
  mayPay,
  dateFromCopy,
  savePapers,
}: {
  papers: Record<PaperField, PaperOnScreen>;
  /** May see and change what a chef is paid with. */
  mayPay: boolean;
  /** The office read the last day of the ID from an approved copy, so it is not typed here. */
  dateFromCopy: boolean;
  savePapers: AnswerAction;
}) {
  const text = (field: PaperField, type: "text" | "date" = "text") => (
    <Field field={field} papers={papers}>
      <Input id={field} name={field} type={type} defaultValue={papers[field].value} autoComplete="off" />
    </Field>
  );
  const choice = (field: "employmentType" | "applyingAs" | "idType") => {
    const options: readonly FieldOption[] = PAPERS[field].options;
    return (
      <Field field={field} papers={papers}>
        <Select name={field} id={field} defaultValue={papers[field].value}>
          <option value="">Nog niet bekend</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
    );
  };
  const number = (field: "idNumber" | "bsn" | "iban") => {
    const { filled, masked } = papers[field];
    return (
      <Field field={field} papers={papers} hint={filled ? `Nu: ${masked}. Laat dit leeg om het zo te laten.` : undefined}>
        <Input id={field} name={field} inputMode={field === "bsn" ? "numeric" : undefined} autoComplete="off" spellCheck={false} />
        {filled ? (
          <span className="mt-2 block">
            <Checkbox name={clearBox(field)} label="Weghalen" aria-label={`${PAPERS[field].label} weghalen`} />
          </span>
        ) : null}
      </Field>
    );
  };

  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
      <h2 className="font-serif text-lg text-ink-900">Papieren en betaalgegevens</h2>
      <p className="mt-1 text-sm text-ink-700">
        Zonder deze gegevens kun je een chef niet inplannen en niet uitbetalen. De chef kan ze zelf invullen, en jij hier
        ook. Neem ze over van het document of van wat de chef je gaf.
      </p>

      <AnswerForm action={savePapers} className="mt-5 grid gap-6">
        <Group title="Wie het is">
          {text("firstName")}
          {text("infix")}
          {text("surname")}
          {text("dateOfBirth", "date")}
          <p className="text-xs text-ink-500 md:col-span-2">
            Neem de naam over zoals die op het ID-bewijs staat. Deze naam komt daarna op alle schermen te staan. Het adres
            vul je in bij{" "}
            <a href="#bewerken" className="text-burgundy underline-offset-4 hover:underline">
              Gegevens bewerken
            </a>
            .
          </p>
        </Group>
        <Group title="Het werk">
          {choice("employmentType")}
          {choice("applyingAs")}
        </Group>
        <Group title="Identiteitsbewijs">
          {choice("idType")}
          {number("idNumber")}
          {dateFromCopy ? (
            <div className="text-sm text-ink-700 md:col-span-2">{DATE_FROM_COPY}</div>
          ) : (
            text("idExpiresAt", "date")
          )}
          <p className="text-xs text-ink-500 md:col-span-2">
            De kopie zelf voeg je toe bij{" "}
            <a href="#documenten" className="text-burgundy underline-offset-4 hover:underline">
              Documenten
            </a>
            .
          </p>
        </Group>
        <Group title="Uitbetalen">
          {mayPay ? (
            <>
              {number("bsn")}
              {number("iban")}
              {text("bankAccountHolderName")}
            </>
          ) : (
            <>
              <ul className="space-y-1 text-sm text-ink-700 md:col-span-2">
                {(["bsn", "iban", "bankAccountHolderName"] as const).map((field) => (
                  <li key={field}>
                    {PAPERS[field].label}: {papers[field].filled ? "ingevuld" : <b className="text-amber-800">ontbreekt</b>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-ink-500 md:col-span-2">Dit kan alleen iemand invullen die de payroll doet.</p>
            </>
          )}
        </Group>
        <FormField
          label="Reden van de wijziging"
          htmlFor={REASON_FIELD}
          hint="Alleen nodig als je iets wijzigt of weghaalt dat al was ingevuld."
        >
          <Select name={REASON_FIELD} id={REASON_FIELD} defaultValue="">
            <option value="">Kies een reden</option>
            {Object.entries(REASONS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
        <div className="flex justify-end">
          <SubmitButton className={btnClass}>Papieren opslaan</SubmitButton>
        </div>
      </AnswerForm>
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="grid gap-4 border-t border-ink-100 pt-4 md:grid-cols-2">
      <legend className="float-left mb-1 w-full font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy md:col-span-2">
        {title}
      </legend>
      {children}
    </fieldset>
  );
}

function Field({
  field,
  papers,
  hint,
  children,
}: {
  field: PaperField;
  papers: Record<PaperField, PaperOnScreen>;
  hint?: string;
  children: ReactNode;
}) {
  // Not everybody has one.
  const missing = !papers[field].filled && field !== "infix";
  return (
    <FormField label={PAPERS[field].label} htmlFor={field} hint={missing ? "Ontbreekt nog." : hint}>
      {children}
    </FormField>
  );
}
