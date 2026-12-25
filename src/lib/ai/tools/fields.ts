/** Input fields that many tools share, so the model reads the same words everywhere. */
import { z } from "zod";

import { formatDutchDateTime, parseDutchDateTime, skippedTimeMessage } from "@/lib/dutch-time";

export const chefIdField = z.string().min(1, "chefId is verplicht").describe("Id van de chef, uit chefs.find");
export const clientIdField = z.string().min(1, "clientId is verplicht").describe("Id van de klant, uit clients.find");
export const shiftIdField = z.string().min(1, "shiftId is verplicht").describe("Id van de dienst, uit shifts.find");
export const hoursIdField = z
  .string()
  .min(1, "hoursId is verplicht")
  .describe("Id van de urenregel, uit hours.list_awaiting_approval");

export const placementIdField = z.string().min(1, "placementId is verplicht").describe("Id van de plaatsing, uit shifts.detail");

/** `mustReadDay` reads it. */
export const dayField = (what: string) => z.string().describe(`${what}, als JJJJ-MM-DD`);

/** "2026-11-01", when that day exists. The confirmation card has to read a day with this same function. */
export function mustReadDay(text: string): string {
  const day = text.trim();
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !parseDutchDateTime(day, "12:00")) throw new Error(`"${text}" is geen bestaande datum. Geef hem als JJJJ-MM-DD`);
  return day;
}

const TIME_WORDS = "Nederlandse tijd als JJJJ-MM-DDTUU:MM, bv. 2026-10-12T08:00";
export const timeField = (what: string) => z.string().describe(`${what}, ${TIME_WORDS}`);

/**
 * The moment the model means: Dutch time, unless it wrote a time zone itself. Null when that date
 * or time does not exist, also 02:30 in the night the clock goes forward. The confirmation card has
 * to read a time with this same function.
 */
export function readTime(text: string): Date | null {
  const typed = text.trim();
  const zone = /(?:Z|[+-]\d{2}:?\d{2})$/i.exec(typed)?.[0];
  const dutch = parseDutchDateTime(zone ? typed.slice(0, -zone.length) : typed);
  if (!dutch) return null;
  if (!zone) return skippedTimeMessage(typed) ? null : dutch;
  const moment = new Date(typed.replace(" ", "T"));
  return Number.isNaN(moment.getTime()) ? null : moment;
}

/** The same for a tool that acts: a time that does not exist is refused in words. */
export function mustReadTime(text: string): Date {
  const moment = readTime(text);
  if (!moment) throw new Error(skippedTimeMessage(text) ?? `"${text}" is geen bestaande datum en tijd. Geef de ${TIME_WORDS}`);
  return moment;
}

/** For the confirmation: "za 12 jun, 17:00", or the text itself with what is wrong. */
export function showTime(text: string): string {
  const moment = readTime(text);
  return moment ? formatDutchDateTime(moment) : `"${text}" (bestaat niet)`;
}

/** `standard` is the number the tool uses when the model gives none. */
export const limitField = (max: number, standard: number) =>
  z.number().int().min(1).max(max).optional().describe(`Hoeveel resultaten hoogstens. Standaard ${standard}`);

/** For a tool with `pages`. */
export const skipField = z.number().int().min(0).optional().describe("Hoeveel regels overslaan. Alleen om de rest van een lijst te lezen");

/** Of a list with who is silent. `did` is what they did before: "werkte", "boekte". */
export const silenceField = (did: string) =>
  z
    .enum(["longest", "recent"])
    .optional()
    .describe(`Wie bovenaan staat: longest = wie het langst niet ${did}, recent = wie kort geleden nog ${did}. Standaard longest`);
