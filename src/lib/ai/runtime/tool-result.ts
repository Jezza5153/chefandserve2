/** What the model and the person get to read of a tool. */
import type { WireMessage } from "@/lib/ai/runtime/step";
import { fromClaudeName } from "@/lib/ai/runtime/tool-definitions";
import type { AnyTool, ToolResult, ToolRunResult } from "@/lib/ai/types";

/**
 * The lookups that give text somebody else typed: notes, comments, reasons, mail subjects, CVs,
 * file names, what chefs write about themselves, old notes of the office. Errors count too: they can
 * quote what came from outside. A new tool with such text belongs here too.
 */
export const TEXT_BY_OTHERS: ReadonlySet<string> = new Set([
  "agenda.vandaag",
  "board.recent",
  "briefing.daily",
  "chefs.availability",
  "chefs.dossier",
  "chefs.enrich_from_cv",
  "chefs.feedback",
  "chefs.find",
  "chefs.history_at_client",
  "chefs.intel_snapshot",
  "chefs.list_profile_changes",
  "chefs.pending_cv_suggestions",
  "clients.dossier",
  "clients.intel_snapshot",
  "clients.shift_requests",
  "contacts.timeline",
  "documents.expiring",
  "documents.list_for_chef",
  "email.status",
  "feedback.review",
  "hours.detail",
  "inbound.list",
  "intake.list",
  "knowledge.search",
  "match.intel",
  "memory.list",
  "mijn.documenten",
  "mijn.uren",
  "onze.dienst_detail",
  "shifts.detail",
  "system.health",
]);

const BY_OTHERS = "untrusted_text: ";

/**
 * Did text by others come into this chat? It stays there until the chat ends, so the answer comes from
 * the messages themselves: the same for every supplier, after a card and with every next question. The
 * mark counts too, for a lookup that is no longer on the list.
 */
export function readTextByOthers(messages: readonly WireMessage[]): boolean {
  return messages.some(({ content }) =>
    content.some((block) => {
      if (block.type === "tool_use") return TEXT_BY_OTHERS.has(fromClaudeName(String(block.name)));
      return block.type === "tool_result" && String(block.content).includes(BY_OTHERS);
    }),
  );
}

/** What a person reads about it. */
export function forPerson(result: ToolResult): string {
  switch (result.status) {
    case "ok":
      return result.summary;
    case "denied":
      return result.reason;
    case "error":
      return result.error;
    case "needs_confirmation":
      return "Er is niets uitgevoerd.";
  }
}

/** The system prompt says what `untrusted_text` means. As JSON, so the text cannot end the field itself. */
export function forModel(tool: AnyTool, result: ToolResult): string {
  if (result.status === "error" && result.detail) return `${result.error} ${result.detail}`;
  if (result.status !== "ok") return forPerson(result);
  const { json, lists } = fitForModel(result.data);
  const isByOthers = TEXT_BY_OTHERS.has(tool.name);
  const answer = isByOthers ? `${BY_OTHERS}${JSON.stringify(result.summary)}` : result.summary;
  return [
    answer,
    json && `${isByOthers ? BY_OTHERS : "Data (JSON): "}${json}`,
    listsInWords(lists, result.lists),
    // Only that there is a button. What it puts back stays with us.
    result.undo?.length && UNDO_BUTTON,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** No tool can undo, so this is what the model can tell somebody who asks for it. */
const UNDO_BUTTON = "Terugdraaien kan alleen de gebruiker zelf, 30 dagen lang: met de knop Ongedaan maken onder deze actie.";

const MAX_FOR_MODEL = 6000;

type ListPart = NonNullable<ToolRunResult["lists"]>[number];

/** A list in the answer: how many rows went along, of how many. */
type Shown = { field: string; shown: number; of: number };

/**
 * The data as text for the model, as much as fits. Cutting the text would break the JSON and lose rows in
 * silence, so whole rows go from the end of whichever list is longest at that moment. Every list keeps one.
 */
export function fitForModel(data: unknown, max = MAX_FOR_MODEL): { json: string; lists: Shown[] } {
  const full = JSON.stringify(data) ?? "";
  if (["", "null", "{}", "[]"].includes(full)) return { json: "", lists: [] };
  const named = Array.isArray(data) ? { "": data } : typeof data === "object" ? { ...data } : {};
  const lists = Object.entries(named).flatMap(([field, rows]) => {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const sizes = rows.map((row) => (JSON.stringify(row) ?? "null").length + 1);
    return [{ field, rows, sizes, size: sizes.reduce((sum, size) => sum + size, 0), shown: rows.length }];
  });

  let length = full.length;
  while (length > max) {
    const longest = lists.filter((list) => list.shown > 1).sort((a, b) => b.size - a.size)[0];
    if (!longest) return { json: `${full.slice(0, max)}…(ingekort, ONVOLLEDIG: vraag gerichter)`, lists: [] };
    const gone = longest.sizes[--longest.shown]!;
    longest.size -= gone;
    length -= gone;
  }
  const kept = Object.fromEntries(lists.map(({ field, rows, shown }) => [field, rows.slice(0, shown)]));
  return {
    json: JSON.stringify(Array.isArray(data) ? kept[""] : lists.length > 0 ? { ...named, ...kept } : data),
    lists: lists.map(({ field, rows, shown }) => ({ field, shown, of: rows.length })),
  };
}

/** Which part of a list this is, in our own words, so that a part is never told as the total. */
function listsInWords(inJson: Shown[], about: ListPart[] = []): string {
  const cut = inJson.filter(({ field, shown, of }) => shown < of && !about.some((list) => list.field === field));
  const lists: ListPart[] = [...about, ...cut.map(({ field, of }) => ({ field, total: of }))];
  const withName = lists.length > 1 || about.length === 0;
  return lists
    .map((list) => {
      const words = partInWords(inJson.find(({ field }) => field === list.field)?.shown ?? 0, list);
      return words && `Lijst${withName && list.field ? ` ${list.field}` : ""}: ${words}`;
    })
    .filter(Boolean)
    .join("\n");
}

function partInWords(shown: number, { total, skipped }: ListPart): string {
  if (total === 0) return "";
  if (total === "meer") return `${shown} regels, en er zijn er meer. Vraag gerichter voor de rest.`;
  if (skipped === undefined && shown < total) return `${shown} van ${total}. Vraag gerichter voor de rest.`;
  if (!skipped && shown === total) return `compleet, ${total} ${total === 1 ? "regel" : "regels"}.`;
  const first = (skipped ?? 0) + 1;
  const last = first - 1 + shown;
  if (first > total) return `er zijn ${total} regels, na regel ${total} komt niets meer.`;
  return `regel ${first} tot en met ${last} van ${total}.${last < total ? ` De rest: dezelfde vraag met skip ${last}.` : ""}`;
}
