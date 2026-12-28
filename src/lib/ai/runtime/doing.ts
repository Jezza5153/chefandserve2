import type { AnyTool } from "@/lib/ai/types";

/** "AI-feedback" and "CV" stay as they are. */
const lowerFirst = (text: string) => (/^[A-Z][^A-Z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text);

/** From the title of a lookup to what the assistant does: [how the title ends or begins, what is said]. */
const LOOKUPS: [title: RegExp, line: (what: string) => string][] = [
  [/^(.+) (?:opzoeken|zoeken)\b.*$/, (what) => `Zoekt ${what} op`],
  [/^(.+) doorzoeken$/, (what) => `Doorzoekt ${what}`],
  [/^Doorzoek (.+)$/, (what) => `Doorzoekt ${what}`],
  [/^(.+) (?:tonen|lezen|bekijken|terugkijken)$/, (what) => `Leest ${what}`],
  [/^((?:Wat|Wie|Waar|Wanneer|Welke|Hoe|Is|Zijn) .+)$/, (what) => `Zoekt uit: ${what}`],
  [/^(.+)$/, (what) => `Leest ${what}`],
];

function lineFor({ title, risk }: Pick<AnyTool, "title" | "risk">): string {
  const what = title.replace(/\s*\([^)]*\)/g, "").trim();
  if (risk === "self") return `Voert uit: ${lowerFirst(what)}`;
  if (risk !== "read") return `Zet klaar: ${lowerFirst(what)}`;
  const yours = what.replace(/\bmijn\b/gi, "je").replace(/\bonze\b/gi, "jullie");
  for (const [title, line] of LOOKUPS) {
    const found = title.exec(yours);
    if (found) return line(lowerFirst(found[1]!));
  }
  return "Zoekt het op";
}

/** What the screen says while these tools work. Made from their titles, never from what goes in or comes out. */
export function doing(tools: readonly Pick<AnyTool, "title" | "risk">[]): string {
  const lines = [...new Set(tools.map(lineFor))];
  const more = lines.length - 1;
  return more > 0 ? `${lines[0]}, en nog ${more} ${more === 1 ? "ding" : "dingen"}` : (lines[0] ?? "Denkt na");
}
