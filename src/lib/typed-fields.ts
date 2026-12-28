/**
 * What somebody typed in a form, read field by field. Pure.
 *
 * Nothing is guessed or rounded: a field that cannot be read counts as a problem, with its name and
 * what to do. Read every field, ask for `problem()`, and only then save.
 *
 *   const typed = typedFields(formData);
 *   const rateCents = typed.rate("clientRateEur", "Klanttarief per uur");
 *   const problem = typed.problem(); // "Klanttarief per uur: dit is geen bedrag. Schrijf het zo: 42,50."
 *   if (problem) return problem;
 */
import { euroError, parseEuroCents, parsePercentBps, percentError } from "@/lib/euro";
import { isValidEmail } from "@/lib/forms/validation";

/** The longest name a list, a mail and a menu can still show. */
const MAX_NAME = 200;

const afterColon = (sentence: string) => sentence.charAt(0).toLowerCase() + sentence.slice(1);

export function typedFields(form: FormData) {
  const problems: string[] = [];
  const text = (field: string) => String(form.get(field) ?? "").trim();
  /** Name the field and say why. */
  const refuse = (label: string, why: string) => {
    problems.push(`${label}: ${afterColon(why)}`);
    return null;
  };

  return {
    text,
    refuse,
    /** A name or another short text. Trimmed, and empty is a problem. */
    required(field: string, label: string): string {
      const typed = text(field);
      if (!typed) refuse(label, "vul dit veld in.");
      if (typed.length > MAX_NAME) refuse(label, `dit is te lang. Het mag hooguit ${MAX_NAME} tekens zijn.`);
      return typed;
    },
    /** In small letters. Empty is null. */
    email(field: string, label: string): string | null {
      const typed = text(field).toLowerCase();
      if (!typed) return null;
      return isValidEmail(typed) ? typed : refuse(label, "dit is geen e-mailadres. Schrijf het zo: naam@bedrijf.nl.");
    },
    /** An hourly rate in whole cents. Empty is null, and zero is no rate. */
    rate(field: string, label: string): number | null {
      const { cents, error } = parseEuroCents(text(field));
      if (error) return refuse(label, euroError(error));
      return cents === 0 ? refuse(label, "vul een bedrag boven nul in, of laat dit veld leeg.") : cents;
    },
    /** Hundredths of a percent. Empty is null. */
    percent(field: string, label: string): number | null {
      const { bps, error } = parsePercentBps(text(field));
      return error ? refuse(label, percentError(error)) : bps;
    },
    /** A whole number within bounds. Empty is null, or a problem when it is `required`. */
    whole(field: string, label: string, min: number, max: number, required = false): number | null {
      const typed = text(field);
      if (!typed && !required) return null;
      const n = /^\d{1,9}$/.test(typed) ? Number(typed) : NaN;
      return n >= min && n <= max ? n : refuse(label, `vul een heel getal in van ${min} tot en met ${max}.`);
    },
    /** One of the choices on the screen. Empty is null, or a problem when it is `required`. */
    choice<T extends string>(field: string, label: string, values: readonly T[], required = false): T | null {
      const typed = text(field);
      if (!typed && !required) return null;
      return values.find((v) => v === typed) ?? refuse(label, "maak een keuze uit de lijst.");
    },
    /** Every problem so far in one text, or null when all is well. */
    problem: (): string | null => problems.join(" ") || null,
  };
}

/** As it compares: a browser sends its own line ends, and the order of ticked boxes means nothing. */
function plain(value: unknown): string {
  if (Array.isArray(value)) return value.length > 0 ? JSON.stringify([...value].sort()) : "null";
  return JSON.stringify(typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() || null : (value ?? null));
}

/**
 * The fields somebody really changed. A form sends all its fields, also the ones that were only on the
 * screen: saving those would undo what a colleague changed in the meantime.
 *
 * `opened` is the record as the form showed it.
 */
export function changedFields<T extends object>(typed: T, opened: { [K in keyof T]?: unknown }): Partial<T> {
  const changed: Partial<T> = { ...typed };
  for (const field of Object.keys(typed) as (keyof T)[]) {
    if (plain(typed[field]) === plain(opened[field])) delete changed[field];
  }
  return changed;
}
