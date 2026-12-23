/**
 * What came over from the old system stands as one block of text in `chefs.notes` and `clients.notes`,
 * next to what was typed there since. This takes the block apart again: one part per note, each with
 * its own day and writer.
 *
 * Nothing is guessed and nothing is left out. The day in the header is the day of the copy, never that
 * of a note. A part without a day of its own says so, also when it stands under a note that has one:
 * people type at the bottom of the field, right under the oldest note.
 */
import { createHash } from "node:crypto";

import { amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";

export type OldPart = {
  /** The same for this note every time, and no other part of this text has it. Somebody else's text can. */
  sourceKey: string;
  /** Day key. Null: not known. */
  notedOn: string | null;
  author: string | null;
  body: string;
  /** The note it stood under, for text without a day: the rest of that note, or typed there later. */
  below: { notedOn: string | null; author: string | null } | null;
};

const HEADER = /^[\s═=]*Oud systeem \(ShiftManager[^)]*\)[\s═=]*$/;
/** Its lines come after it, each with a bullet. */
const FULL_BRIEFING = /^\s*Briefing \(volledig, oud systeem\):/;
const LABEL =
  /^\s*(?:(?:Historie|Voorwaarden) oud systeem|(?:Vestigingen|Tarieven|Briefing|Favorieten|Blacklist) \(oud\)|Briefing \(volledig, oud systeem\)):/;
const BULLET = /^\s*•\s*/;
/**
 * "• 2025-10-22 (wie): tekst" of a chef, "• 3 | 08/07/2026 | Evaluatie | tekst" of a client. Only a day
 * that stands apart like this is the day of the note: "• 24-12-2022 gesloten" is about that day.
 */
const NOTE =
  /^\s*[•*-]?\s*(\d+\s*\|\s*)?(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})[-/](\d{1,2})[-/](\d{4}))\s*(?:\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*:|[:|])\s*(.*)$/;
/** A line as the copy made them. */
const isCopied = (line: string) => LABEL.test(line) || (BULLET.test(line) && NOTE.test(line));

type Draft = Omit<OldPart, "sourceKey">;

/** An old note cannot be from after today, and the years before 2000 are how a computer writes "no day". */
function dayKey(year: string, month: string, day: string, today: string): string | null {
  const key = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  return parseDutchDateTime(key, "12:00") && key >= "2000-01-01" && key <= today ? key : null;
}

function readNote(line: string, today: string): Draft | null {
  const m = NOTE.exec(line);
  if (!m) return null;
  const [, number = "", y, mo, d, day, month, year, who, text] = m;
  const notedOn = y ? dayKey(y, mo, d, today) : dayKey(year, month, day, today);
  const whole = line.replace(BULLET, "").trim();
  return { notedOn, author: who?.trim() || null, body: notedOn && text ? `${number}${text}` : whole, below: null };
}

/** `own`: what stands before the block, word for word. The whole text when there is no block. */
export function splitOldDossier(text: string, today = amsterdamDayKey(new Date())): { own: string; parts: OldPart[] } {
  const lines = text.trim().split(/\r\n?|\n/);
  // The briefing came with a copy of its own. Without a header, because somebody took it away: the first line of the copy.
  const headed = lines.some((line) => HEADER.test(line));
  const start = lines.findIndex((line) => (headed ? HEADER.test(line) || FULL_BRIEFING.test(line) : isCopied(line)));
  if (start < 0) return { own: text.trim(), parts: [] };
  const block = lines.slice(start);
  /** Up to here a line belongs to the one above it. Below it, somebody may have typed it later. */
  const lastCopied = block.findLastIndex(isCopied);

  const parts: Draft[] = [];
  const add = (part: Draft): Draft => {
    parts.push(part);
    return part;
  };
  /** The last note, as long as nothing with a name of its own came after it. */
  let note: Draft | null = null;
  /** What the next line belongs to when it does not start something itself. */
  let open: Draft | null = null;
  /** The copy made it, and gave every note a dot. So a day at the start of a next line is part of the text. */
  let copied = false;
  const loose = (body: string): Draft => ({
    notedOn: null,
    author: null,
    body,
    below: note && { notedOn: note.notedOn, author: note.author },
  });

  for (const [i, line] of block.entries()) {
    const partOfText = open !== null && copied && i < lastCopied && !BULLET.test(line);
    const dated = partOfText ? null : readNote(line, today);
    if (HEADER.test(line)) {
      note = null;
      open = null;
    } else if (!line.trim()) {
      open = null;
    } else if (dated) {
      note = dated;
      open = add(dated);
    } else if (LABEL.test(line)) {
      note = null;
      open = add(loose(line));
    } else if (BULLET.test(line) && !(open && FULL_BRIEFING.test(open.body))) {
      open = add(loose(line.replace(BULLET, "")));
    } else if (open && !(open === note && i > lastCopied)) {
      open.body += `\n${line}`;
      continue;
    } else {
      open = add(loose(line));
    }
    copied = isCopied(line);
  }

  const seen = new Map<string, number>();
  return {
    own: lines.slice(0, start).join("\n").trim(),
    parts: parts.flatMap((part) => {
      const body = part.body.trim();
      // A dot with nothing behind it.
      if (!body) return [];
      // Without the lines under the first: which note those belong to can change when somebody types below it.
      const about = JSON.stringify([part.notedOn, part.author, body.split("\n")[0]]);
      const hash = createHash("sha256").update(about).digest("hex").slice(0, 32);
      const nth = (seen.get(hash) ?? 0) + 1;
      seen.set(hash, nth);
      return { ...part, body, sourceKey: `${hash}-${nth}` };
    }),
  };
}
