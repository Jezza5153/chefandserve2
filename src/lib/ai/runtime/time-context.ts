/**
 * Tells the model what "now" is in Amsterdam. Without it the model does not know the date, and its
 * "morgen", "volgende week" and week numbers float. It goes along with the question: in the system
 * prompt it would end the cache every minute.
 */
import { amsterdamDayKey, formatDutchDay, formatDutchTime, isoWeekOfKey } from "@/lib/dutch-time";

/** "Het is nu woensdag 10 juni 2026, 14:32 uur …" */
export function timeContextBlock(now: Date = new Date()): string {
  const day = formatDutchDay(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `Het is nu ${day}, ${formatDutchTime(now)} uur (Amsterdam, week ${isoWeekOfKey(amsterdamDayKey(now))}).`;
}
