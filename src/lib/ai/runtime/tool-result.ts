/** What the model and the person get to read of a tool. */
import type { WireMessage } from "@/lib/ai/runtime/step";
import { fromClaudeName } from "@/lib/ai/runtime/tool-definitions";
import type { AnyTool, ToolResult } from "@/lib/ai/types";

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
  const json = jsonForBrain(result.data);
  // Only that there is a button. What it puts back stays with us.
  const button = result.undo?.length ? `\n\n${UNDO_BUTTON}` : "";
  if (TEXT_BY_OTHERS.has(tool.name)) {
    return `${BY_OTHERS}${JSON.stringify(result.summary)}${json ? `\n\n${BY_OTHERS}${json}` : ""}${button}`;
  }
  return `${result.summary}${json ? `\n\nData (JSON): ${json}` : ""}${button}`;
}

/** No tool can undo, so this is what the model can tell somebody who asks for it. */
const UNDO_BUTTON = "Terugdraaien kan alleen de gebruiker zelf, 30 dagen lang: met de knop Ongedaan maken onder deze actie.";

const JSON_FOR_BRAIN_MAX = 6000;

/** Serialize tool data for the brain, capped. Cutting the text would break the JSON and lose
 *  rows in silence: the model then answers "8 chefs" when there were 25. Instead drop whole
 *  trailing ELEMENTS from the biggest array and tell the model it's a subset. */
export function jsonForBrain(data: unknown, max = JSON_FOR_BRAIN_MAX): string {
  if (data === undefined || data === null) return "";
  const enc = (v: unknown): string => {
    try {
      return JSON.stringify(v) ?? "";
    } catch {
      return "";
    }
  };
  const full = enc(data);
  if (!full || full === "{}" || full === "[]") return "";
  if (full.length <= max) return full;

  const trim = (arr: unknown[]): { kept: unknown[]; total: number } => {
    const total = arr.length;
    let kept = arr.slice();
    while (kept.length > 1 && enc(kept).length > max) kept = kept.slice(0, Math.max(1, Math.floor(kept.length / 2)));
    while (kept.length > 1 && enc([...kept].concat()).length > max) kept = kept.slice(0, kept.length - 1);
    return { kept, total };
  };

  if (Array.isArray(data)) {
    const { kept, total } = trim(data);
    const out = enc(kept);
    // trim() floors at 1 element, so a single element bigger than `max` would otherwise blow the
    // cap entirely (a 1MB blob despite a 6000-char budget). Guard like the object branch below:
    // only return the element-trimmed form if it actually fits; else fall through to the char-slice.
    if (out.length <= max) return `${out}\n…(${kept.length} van ${total} getoond — vraag gerichter voor de rest)`;
  }
  if (typeof data === "object") {
    const obj = data as Record<string, unknown>;
    let field: string | null = null;
    let biggest = -1;
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v)) {
        const len = enc(v).length;
        if (len > biggest) {
          biggest = len;
          field = k;
        }
      }
    }
    if (field) {
      const { kept, total } = trim(obj[field] as unknown[]);
      const out = enc({ ...obj, [field]: kept });
      if (out.length <= max) return `${out}\n…(${field}: ${kept.length} van ${total} getoond — vraag gerichter voor de rest)`;
    }
  }
  // Last resort: char-slice, but tell the model it's incomplete so it doesn't answer blind.
  return `${full.slice(0, max)}…(ingekort — ONVOLLEDIG, vraag gerichter)`;
}
