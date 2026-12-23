/**
 * What goes along with a question: the time and the open page.
 *
 * `timeContextBlock` tells the model what "now" is in Amsterdam. Without it the model does not know the date, and its
 * "morgen", "volgende week" and week numbers float. It goes along with the question: in the system
 * prompt it would end the cache every minute.
 */
import { amsterdamDayKey, formatDutchDay, formatDutchTime, isoWeekOfKey } from "@/lib/dutch-time";

/** "Het is nu woensdag 10 juni 2026, 14:32 uur …" */
export function timeContextBlock(now: Date = new Date()): string {
  const day = formatDutchDay(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `Het is nu ${day}, ${formatDutchTime(now)} uur (Amsterdam, week ${isoWeekOfKey(amsterdamDayKey(now))}).`;
}

/**
 * Which page the question is about. The path comes from the browser, so only a clean /admin path
 * counts. The page of one chef, client or shift already has its id in the path.
 */
export function pageLine(path: string | undefined): string[] {
  if (!path || !/^\/admin[\w/.[\]-]*$/.test(path)) return [];
  const page = path.slice(0, 200);
  const [, kind, id] = page.match(/^\/admin\/business\/(chefs|clients|shifts)\/([\w-]{6,})(?:\/|$)/) ?? [];
  const about = { chefs: "één chef, met chefId", clients: "één klant, met clientId", shifts: "één dienst, met shiftId" }[kind ?? ""];
  return [`Open pagina: ${page}${about ? `. Die gaat over ${about} ${id}` : ""}.`];
}
