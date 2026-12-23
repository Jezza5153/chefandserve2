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
};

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
export const LIST_LIMITS = { tools: 124, characters: 100_000 } as const;

/** Claude allows no dot in a name: "hours.approve" goes out as "hours__approve". */
export function toClaudeName(name: string): string {
  // One dot and never two underscores in a row, or the way back would be a guess.
  if (!/^[a-z0-9]+(_[a-z0-9]+)*\.[a-z0-9]+(_[a-z0-9]+)*$/.test(name) || name.length > 63) {
    throw new Error(`Tool-naam past niet bij Claude: ${name}`);
  }
  return name.replace(".", "__");
}

export const fromClaudeName = (name: string): string => name.replace("__", ".");

/** The tools somebody may use (`registry.list()`), as Claude wants to receive them. */
export function claudeToolDefinitions(tools: readonly AnyTool[]): ClaudeToolDefinition[] {
  return tools
    .map((t): ClaudeToolDefinition => {
      const strict = isStrict(t);
      return {
        name: toClaudeName(t.name),
        description: t.description,
        input_schema: zodToJsonSchema(t.input, { strict }),
        ...(strict ? { strict: true } : {}),
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}
