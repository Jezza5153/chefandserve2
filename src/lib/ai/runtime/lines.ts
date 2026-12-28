/**
 * Several things on one yes. They go one after the other. A line that is refused for a reason we know is
 * skipped and the next one goes on; a line of which nobody knows how it ended stops the rest. Nothing
 * that was done is put back: the messages about it may have left.
 */
import type { LineEnd, ToolRunResult } from "@/lib/ai/types";

/** The most that stand on one card. A tool can allow fewer. */
export const MAX_LINES = 25;
/** The request ends at 300 seconds, and what happened still has to be stored and told. */
const LIMIT_MS = 200_000;

/** `why`: in plain Dutch, for the person. */
type Done = Pick<ToolRunResult, "undo" | "ids"> & { ok: true };
/** `stop`: it is half done, or the next one would go wrong in the same way. */
type Refused = { ok: false; why: string; stop?: true };

/**
 * Carries out `one` for each thing. Only a reason that is known comes back as `ok: false`; whatever
 * `one` throws counts as unknown. Put what this gives in the result of the tool.
 */
export async function runLines<T>(
  things: readonly T[],
  one: (thing: T) => Promise<Done | Refused>,
  limitMs = LIMIT_MS,
): Promise<Required<Pick<ToolRunResult, "lines" | "undo" | "ids">>> {
  const until = Date.now() + limitMs;
  const lines: LineEnd[] = [];
  const undo: NonNullable<ToolRunResult["undo"]> = [];
  const ids: string[] = [];
  let stop = false;
  for (const thing of things) {
    stop ||= Date.now() >= until;
    if (stop) {
      lines.push({ ended: "not_tried" });
      continue;
    }
    try {
      const result = await within(until, one(thing));
      lines.push(result.ok ? { ended: "done" } : { ended: result.stop ? "unsure" : "skipped", why: result.why });
      stop = !result.ok && result.stop === true;
      if (result.ok) {
        undo.push(...(result.undo ?? []));
        ids.push(...(result.ids ?? []));
      }
    } catch (err) {
      console.error("[ai] one of several lines failed:", err instanceof Error ? err.message : err);
      lines.push({ ended: "unsure" });
      stop = true;
    }
  }
  return { lines, undo, ids };
}

async function within<R>(until: number, work: Promise<R>): Promise<R> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no answer in time")), until - Date.now());
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** "3 van 5 gedaan: ... Overgeslagen: ... (reden). Niet geprobeerd: ...", with the label of each line. */
export function linesInWords(labels: readonly string[], lines: readonly LineEnd[]): string {
  const named = (ended: LineEnd["ended"]) =>
    lines.flatMap((line, i) => (line.ended === ended ? [`${labels[i]}${line.why ? ` (${line.why.replace(/\.$/, "")})` : ""}`] : [])).join("; ");
  const [done, skipped, unsure, notTried] = [named("done"), named("skipped"), named("unsure"), named("not_tried")];
  return [
    `${lines.filter((line) => line.ended === "done").length} van ${lines.length} gedaan${done ? `: ${done}` : ""}.`,
    skipped && `Overgeslagen: ${skipped}.`,
    unsure && `Niet zeker: ${unsure}. Controleer dat eerst.`,
    notTried && `Niet geprobeerd: ${notTried}.`,
  ]
    .filter(Boolean)
    .join(" ");
}
