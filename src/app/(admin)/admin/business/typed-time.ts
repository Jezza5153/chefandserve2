import { dutchInputValue, parseDutchDateTime, skippedTimeMessage } from "@/lib/dutch-time";

/**
 * The Dutch time somebody typed in a datetime-local field, or the sentence for on the form.
 *
 * `was` is the moment the form opened with. A field that was not touched keeps it: in the night
 * the clock goes back 02:30 comes twice, and the field cannot show which of the two it is.
 */
export function readTypedTime(
  field: string,
  typed: string,
  was?: Date,
): { at: Date } | { at: null; error: string } {
  if (was && dutchInputValue(was) === typed) return { at: was };
  const at = parseDutchDateTime(typed);
  if (!at) return { at: null, error: `${field}: vul een datum en een tijd in.` };
  const skipped = skippedTimeMessage(typed);
  return skipped ? { at: null, error: `${field}: ${skipped}` } : { at };
}
