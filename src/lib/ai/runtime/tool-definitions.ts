/**
 * Our tools in the shape of Claude's Messages API (`tools` in the request).
 *
 * The list is part of the prompt that Claude's cache keeps, so it must come out byte for
 * byte the same every time: sorted by name, whatever order the tools come in.
 * tests/unit/golden/claude-tools.json holds the result for review.
 */
import type { AnyTool } from "@/lib/ai/types";
import { zodToJsonSchema, type JsonSchema } from "@/lib/ai/runtime/zod-schema";

export type ClaudeToolDefinition = {
  name: string;
  description: string;
  input_schema: JsonSchema;
  strict?: true;
  /** Claude does not see it until a search finds it. */
  defer_loading?: true;
};

/** Claude's own tool that finds a hidden one, by the words of its name, description and fields. */
export const TOOL_SEARCH = { type: "tool_search_tool_bm25_20251119", name: "tool_search_tool_bm25" } as const;

/**
 * The tools for which Claude guarantees an input that fits the schema: money first, then
 * what reaches a chef, a client or a colleague. Claude 5.5 and older refuse a request in which
 * the strict tools together pass STRICT_LIMITS, so a new one takes the place of another. A new tool
 * says it itself, with `strict: true`.
 */
export const STRICT_LIMITS = { tools: 20, optional: 24, union: 16 } as const;
export const STRICT_TOOLS: ReadonlySet<string> = new Set([
  "clients.decide_shift_request",
  "hours.approve",
  "hours.reject",
  "placements.cancel",
  "placements.complete",
  "placements.confirm",
  "chefs.approve_profile_change",
  "chefs.reject_profile_change",
  "chefs.request_profile_data",
  "chefs.send_availability_reminder",
  "email.send",
  "email.send_to_chef",
  "email.send_to_client",
  "hours.send_reminder",
  "onboarding.request_missing",
  "placements.propose",
  "placements.reply",
  "roster.publish",
]);

export const isStrict = (tool: AnyTool): boolean => tool.strict === true || STRICT_TOOLS.has(tool.name);

/** The most that fits: a longer list costs more with every question, and makes a wrong choice likelier. */
export const LIST_LIMITS = { tools: 124, characters: 110_000, withoutActing: 96_000 } as const;

/**
 * The lookups that are there from the start when Claude searches for the rest: what most questions
 * begin with. A tool that changes or sends something is never hidden. Claude would say "dat kan ik
 * niet" about it, and that is the worst mistake.
 */
export const ALWAYS_THERE: ReadonlySet<string> = new Set([
  "business.overview",
  "chefs.dossier",
  "chefs.find",
  "chefs.match_requirement",
  "chefs.work_summary",
  "clients.dossier",
  "clients.find",
  "clients.history",
  "hours.detail",
  "hours.list_awaiting_approval",
  "intake.list",
  "knowledge.search",
  "planner.cockpit",
  "shifts.detail",
  "shifts.find",
  "shifts.suggest_chefs",
]);

export const isHidden = (tool: AnyTool): boolean => tool.risk === "read" && !ALWAYS_THERE.has(tool.name);

/** Claude allows no dot in a name: "hours.approve" goes out as "hours__approve". */
export function toClaudeName(name: string): string {
  // One dot and never two underscores in a row, or the way back would be a guess.
  if (!/^[a-z0-9]+(_[a-z0-9]+)*\.[a-z0-9]+(_[a-z0-9]+)*$/.test(name) || name.length > 63) {
    throw new Error(`Tool-naam past niet bij Claude: ${name}`);
  }
  return name.replace(".", "__");
}

export const fromClaudeName = (name: string): string => name.replace("__", ".");

/** The tools somebody may use (`registry.list()`), as Claude wants to receive them. With `search` some are hidden. */
export function claudeToolDefinitions(tools: readonly AnyTool[], search = false): ClaudeToolDefinition[] {
  return tools
    .map((t): ClaudeToolDefinition => {
      const strict = isStrict(t);
      return {
        name: toClaudeName(t.name),
        description: t.description,
        input_schema: zodToJsonSchema(t.input),
        ...(strict ? { strict: true } : {}),
        ...(search && isHidden(t) ? { defer_loading: true } : {}),
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}
