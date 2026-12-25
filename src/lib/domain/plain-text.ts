/**
 * Text as people type it when they look something up: small letters, no accents. "José" and "jose" are
 * the same word, "Łukasz" and "lukasz" too. For a text here and for a column, and both do the same.
 */
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/** Letters that are no plain letter with an accent. */
const WRITTEN_OUT = { ł: "l", ø: "o", đ: "d", ð: "d", ı: "i", þ: "th", ß: "ss", æ: "ae", œ: "oe" };
const OTHER = Object.entries(WRITTEN_OUT);

export function plainText(text: string): string {
  const plain = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return OTHER.reduce((done, [letter, written]) => done.replaceAll(letter, written), plain);
}

export function plainColumn(column: SQLWrapper): SQL {
  const plain = sql`lower(regexp_replace(normalize(coalesce(${column}, ''), NFD), '[\\u0300-\\u036f]', '', 'g'))`;
  return OTHER.reduce((done, [letter, written]) => sql`replace(${done}, ${letter}, ${written})`, plain);
}

/** The words of a text, once each. Letters and digits only, so safe inside a pattern. */
export const plainWords = (text: string): string[] => [...new Set(plainText(text).match(/[\p{L}\p{N}]+/gu) ?? [])];

/** One SQL value with all of these texts. A plain list would arrive as separate values. */
export const textArray = (texts: string[]): SQL => sql`array[${sql.join(texts.map((t) => sql`${t}`), sql`, `)}]::text[]`;
