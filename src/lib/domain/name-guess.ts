/**
 * Who may be meant when nobody has the name that was typed. A guess is a question back to the person
 * who asked, never an answer: "Jansen" and "Janssen" can both work here.
 *
 * Compared word by word, like `legacy-match.ts` does. A score over the whole name would find somebody
 * who only shares "van" and "hotel".
 */
import { kenmerkendeWoorden } from "@/lib/domain/legacy-match";
import { plainText } from "@/lib/domain/plain-text";

const MOST = 3;

/** "Meijer" and "Meyer" sound the same. */
const wordsAsHeard = (text: string): string[] => plainText(text).replace(/ij/g, "y").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Short words that say nothing about who it is. Other short words do: Jo Bakker is not Piet Bakker. */
const SMALL = new Set(["de", "te", "v", "d", "vd", "t", "b", "n", "bv", "nv"]);

function tellingWords(q: string): string[] {
  const words = wordsAsHeard(q);
  const long = kenmerkendeWoorden(words.join(" "));
  return words.filter((word) => (word.length > 2 ? long.has(word) : !SMALL.has(word)));
}

/** How many letters may be wrong. In a short name one other letter is somebody else: Tim is not Tom. */
function mayDiffer(a: string, b: string): number {
  const length = Math.max(a.length, b.length);
  return length >= 8 ? 2 : length >= 4 ? 1 : 0;
}

/** Letters too many, missing or wrong. Two letters that changed places count as one. */
function wrongLetters(a: string, b: string): number {
  const cost = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i || j));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const other = a[i - 1] === b[j - 1] ? 0 : 1;
      let least = Math.min(cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1, cost[i - 1]![j - 1]! + other);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) least = Math.min(least, cost[i - 2]![j - 2]! + 1);
      cost[i]![j] = least;
    }
  }
  return cost[a.length]![b.length]!;
}

/** The words of a name, and neighbours as one word: somebody types "vandenberg" or "annemarie". */
function pieces(name: string): string[] {
  const words = wordsAsHeard(name);
  return words.flatMap((_, from) => words.slice(from).map((_, more) => words.slice(from, from + more + 1).join("")));
}

/** How far the typed words are from this name. Null when one of them has no counterpart in it. */
function distance(typed: string[], name: string[]): number | null {
  let total = 0;
  for (const word of typed) {
    const fits = name.map((piece) => {
      if (piece.startsWith(word)) return 0;
      const most = mayDiffer(word, piece);
      if (Math.abs(word.length - piece.length) > most) return Infinity;
      const wrong = wrongLetters(word, piece);
      return wrong <= most ? wrong : Infinity;
    });
    const best = Math.min(...fits);
    if (best === Infinity) return null;
    total += best;
  }
  return total;
}

/** At most three, the closest first. Who has two names here, such as a client and the contact person, counts once. */
export function guessNames<T>(q: string, rows: { value: T; name: string }[]): T[] {
  const typed = tellingWords(q);
  if (typed.length === 0) return [];
  const found = rows.flatMap(({ value, name }) => {
    const wrong = distance(typed, pieces(name));
    return wrong === null ? [] : [{ value, name, wrong }];
  });
  found.sort((a, b) => a.wrong - b.wrong || a.name.localeCompare(b.name, "nl"));
  return [...new Set(found.map(({ value }) => value))].slice(0, MOST);
}
