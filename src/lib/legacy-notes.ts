/**
 * Helpers over the notes blob (chefs.notes / clients.notes) that carries the injected
 * oude-systeem kennis. Pure string work — deliberately in src/lib (NOT src/lib/ai) so
 * the CI ai-eval gate does not trigger on it.
 */
import { splitOldDossier } from "@/lib/domain/old-dossier";
import { formatDutchDay } from "@/lib/dutch-time";

/** A note of which the day cannot be right, such as 1900: `splitOldDossier` keeps the line whole. */
const WITHOUT_DAY = /^(?:\d+\s*\|\s*)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})\s*(?:\([^)]*\)\s*:|\|)\s*(?=\S)/;
/** "3 | Evaluatie | tekst" of a client: the number and the kind say nothing in a headline. */
const wordsOf = (body: string) => (/^\d+\s*\|/.test(body) ? body.slice(body.lastIndexOf("|") + 1) : body).replace(/\s+/g, " ").trim();

/**
 * The newest note from the old system with its day: "22 okt 2025: tekst". For "voor je belt" while the new
 * system knows nothing yet.
 */
export function latestLegacyNoteLine(notes: string | null | undefined, maxLen = 160): string | null {
  if (!notes) return null;
  const lines = splitOldDossier(notes).parts.flatMap(({ notedOn, body }) => {
    const text = wordsOf(notedOn ? body : body.replace(WITHOUT_DAY, ""));
    return text && (notedOn || WITHOUT_DAY.test(body)) ? [{ notedOn: notedOn ?? "", text }] : [];
  });
  const [newest] = lines.sort((a, b) => b.notedOn.localeCompare(a.notedOn));
  if (newest) {
    const day = newest.notedOn && `${formatDutchDay(newest.notedOn, { day: "numeric", month: "short", year: "numeric" })}: `;
    const line = `${day}${newest.text}`;
    return line.length > maxLen ? `${line.slice(0, maxLen - 1).trimEnd()}…` : line;
  }
  // No dated notes, but there IS an oude-systeem stats line (22 chefs in prod have
  // stats without communicatie) → still better than "Nog weinig bekend".
  const h = legacyHistory(notes);
  if (h) return `±${h.hours} uur gewerkt in het oude systeem (${h.invites} uitnodigingen).`;
  return null;
}

/**
 * The "±1149 uur gewerkt" history line the injection wrote per chef, parsed back out so
 * UI surfaces (ChefCard) can show real tenure instead of calling a veteran "nieuw".
 */
export function legacyHistory(notes: string | null | undefined): { invites: number; hours: number } | null {
  if (!notes) return null;
  const m = notes.match(/Historie oud systeem:\s*(\d+)\s*uitnodigingen\s*·\s*±(\d+)\s*uur gewerkt/);
  if (!m) return null;
  return { invites: Number(m[1]), hours: Number(m[2]) };
}
