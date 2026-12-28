/**
 * Amounts and percentages as somebody types them. Pure: also for a form in the browser.
 *
 * Read by its characters, never as a decimal number, so no cent gets lost. The Dutch way: a comma
 * for the cents, a point or a space per thousand. A point also counts for the cents when one or
 * two digits follow it: "42.50" is 42,50 and "1.250" is twelve hundred and fifty.
 */

/** Why an amount was not read. The sentence: `euroError`, or `common.amountProblem` in the dictionary. */
export type EuroProblem = "not_a_number" | "separators" | "too_many_decimals" | "negative" | "too_large";

type Typed = FormDataEntryValue | null | undefined;

/** The columns hold whole cents up to about 21 million euro. A technical limit, not a highest rate. */
const MAX_CENTS = 999_999_999;
const MAX_PERCENT_BPS = 99_999;
/** Longer is no amount. Looked at first: the patterns below get slow on a pasted book. */
const MAX_TYPED = 500;

/** The Dutch sentences. The dictionary uses the same ones. */
export const EURO_ERRORS: Record<EuroProblem, string> = {
  not_a_number: "Dit is geen bedrag. Schrijf het zo: 42,50.",
  separators: "De punten en komma's staan niet goed. Schrijf het zo: 1.250,00.",
  too_many_decimals: "Een bedrag heeft hooguit twee cijfers achter de komma. Duizend schrijf je als 1.000 of 1000.",
  negative: "Een bedrag onder nul kan hier niet.",
  too_large: "Dit bedrag is te hoog. Het mag hooguit € 9.999.999,99 zijn.",
};

export const euroError = (problem: EuroProblem): string => EURO_ERRORS[problem];

export type EuroAnswer = { cents: number | null; error: null } | { cents: null; error: EuroProblem };

/** What somebody typed, in whole cents. Nothing typed is `null` without an error. */
export function parseEuroCents(text: Typed, opts: { negative?: boolean } = {}): EuroAnswer {
  const typed = String(text ?? "").replace(/\s+/g, " ").trim().replace(/[\u2212\u2013]/g, "-");
  if (!typed) return { cents: null, error: null };
  const refuse = (error: EuroProblem) => ({ cents: null, error });
  if (typed.length > MAX_TYPED) return refuse("not_a_number");

  const signed = typed.replace(/^(-? ?)€ ?| ?€$/, "$1");
  const below = signed.startsWith("-");
  const amount = signed.replace(/^- ?/, "");
  // "50,-" is fifty euro.
  if (!/^[\d., ]*\d[\d., ]*-{0,2}$/.test(amount)) return refuse("not_a_number");
  const plain = amount.replace(/^[1-9]\d{0,2}(?:(?:\.\d{3})+|(?: \d{3})+)(?=,|$)/, (groups) => groups.replace(/\D/g, ""));
  const read = /^(\d*)(?:[.,](\d{1,2}|--?))?$/.exec(plain);
  if (!read) return refuse(/^\d*[.,]\d{3,}$/.test(plain) ? "too_many_decimals" : "separators");
  if (below && !opts.negative) return refuse("negative");

  const [, whole, rest = ""] = read;
  const cents = Number(whole) * 100 + Number(rest.replace(/-/g, "").padEnd(2, "0"));
  if (cents > MAX_CENTS) return refuse("too_large");
  return { cents: below && cents ? -cents : cents, error: null };
}

/** An amount as it stands in a field, and as `parseEuroCents` reads it again: 4250 is "42,50". */
export function euroInputValue(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  const digits = String(Math.abs(Math.round(cents))).padStart(3, "0");
  return `${cents < 0 ? "-" : ""}${digits.slice(0, -2)},${digits.slice(-2)}`;
}

/** The Dutch sentence for a percentage that was not read. */
export function percentError(problem: EuroProblem): string {
  if (problem === "negative") return "Een percentage onder nul kan hier niet.";
  if (problem === "too_large") return "Dit percentage is te hoog. Het mag hooguit 999,99 zijn.";
  if (problem === "too_many_decimals") return "Een percentage heeft hooguit twee cijfers achter de komma.";
  return "Dit is geen percentage. Schrijf het zo: 12,5.";
}

/** A percentage in hundredths of a percent: "12,5" and "12.5 %" are 1250. The same rules as for an amount. */
export function parsePercentBps(text: Typed): { bps: number | null; error: null } | { bps: null; error: EuroProblem } {
  const typed = String(text ?? "").trim();
  if (typed.includes("€") || typed.length > MAX_TYPED) return { bps: null, error: "not_a_number" };
  const { cents, error } = parseEuroCents(typed.replace(/\s*%$/, ""));
  if (error) return { bps: null, error };
  if (cents === null) return typed ? { bps: null, error: "not_a_number" } : { bps: null, error: null };
  return cents > MAX_PERCENT_BPS ? { bps: null, error: "too_large" } : { bps: cents, error: null };
}
