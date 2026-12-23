/**
 * How many characters the free fields of the two profile pages may hold. The field stops there, and the
 * server looks again.
 *
 * `text` is as long as the onboarding form allows: what a chef wrote there still fits on the own page.
 */
export const LONGEST = {
  name: 200,
  email: 254,
  phone: 60,
  city: 100,
  address: 500,
  languages: 200,
  /** A KvK or BTW number. */
  number: 60,
  text: 2000,
  reason: 1000,
} as const;

/** `stored`: what the field shows when the page opens. */
type Field = { name: string; label: string; max: number; stored?: string | null };

/** A line end counts once, as it does while typing. */
const asTyped = (value: unknown) => String(value ?? "").trim().replace(/\r\n/g, "\n");

/**
 * The first field that holds too much. What was stored before and did not change may stay, however long:
 * otherwise nobody with an older, longer text could save the rest of the page.
 */
export function tooLong(form: FormData, fields: Field[]): Field | null {
  return (
    fields.find((f) => {
      const typed = asTyped(form.get(f.name));
      return typed.length > f.max && typed !== asTyped(f.stored);
    }) ?? null
  );
}
