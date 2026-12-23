/** Reads the start, end and pause a chef types. The form uses it while typing, the server when saving. */
import { dutchInputValue, parseDutchDateTime, skippedTimeMessage } from "@/lib/dutch-time";

export type WorkedTime =
  | { ok: true; startedAt: Date; endedAt: Date; workedMinutes: number }
  | { ok: false; error: "bad-times" | "skipped-time" | "break-too-long" };

/** The moments a form opened with. */
export type WasWorked = { startedAt: Date; endedAt: Date };

/**
 * `start` and `end` are values of a datetime-local field, in Dutch time. A field that was not
 * touched keeps its moment in `was`: in the night the clock goes back 02:30 comes twice, and the
 * field cannot show which of the two it is.
 */
export function readWorkedTime(start: string, end: string, breakMinutes: number, was?: WasWorked): WorkedTime {
  if (skippedTimeMessage(start) || skippedTimeMessage(end)) return { ok: false, error: "skipped-time" };
  const read = (typed: string, old?: Date) =>
    old && dutchInputValue(old) === typed ? old : parseDutchDateTime(typed);
  const startedAt = read(start, was?.startedAt);
  const endedAt = read(end, was?.endedAt);
  if (!startedAt || !endedAt || endedAt <= startedAt) return { ok: false, error: "bad-times" };
  const workedMinutes = Math.floor((endedAt.getTime() - startedAt.getTime()) / 60000) - breakMinutes;
  if (workedMinutes <= 0) return { ok: false, error: "break-too-long" };
  return { ok: true, startedAt, endedAt, workedMinutes };
}
