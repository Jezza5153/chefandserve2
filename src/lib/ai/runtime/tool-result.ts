/** What the model and the person get to read of a tool. */
import type { AnyTool, ToolResult } from "@/lib/ai/types";

/**
 * The lookups that give text somebody else typed: notes, comments, reasons, mail subjects, CVs,
 * file names, old notes of the office. A new tool with such text belongs here too.
 */
export const TEXT_BY_OTHERS: ReadonlySet<string> = new Set([
  "agenda.vandaag",
  "board.recent",
  "briefing.daily",
  "chefs.availability",
  "chefs.dossier",
  "chefs.enrich_from_cv",
  "chefs.feedback",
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
]);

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
  if (TEXT_BY_OTHERS.has(tool.name)) {
    return `untrusted_text: ${JSON.stringify(result.summary)}${json ? `\n\nuntrusted_text: ${json}` : ""}`;
  }
  return json ? `${result.summary}\n\nData (JSON): ${json}` : result.summary;
}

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
