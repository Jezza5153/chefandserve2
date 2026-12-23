/**
 * The tool registry — the assistant's complete set of "hands". Each tool is a typed,
 * permission-tagged, risk-tiered capability. The registry is the single source of
 * truth the brain sees and the executor dispatches through.
 */
import type { AnyZodObject, ZodType } from "zod";

import { skipField } from "@/lib/ai/tools/fields";
import type { AnyTool, RiskTier, ToolDef, ToolRunResult } from "@/lib/ai/types";
import { zodToJsonSchema, type JsonSchema } from "@/lib/ai/runtime/zod-schema";
import { formatDutchDateTime } from "@/lib/dutch-time";

/** A moment that is text already: a date from JSON, or a raw one from the database. */
const UTC_TEXT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|\+00(:00)?)$/;

/** The model reads the data as text, so a moment goes along as Dutch time: "za 12 jun 2027, 17:00". */
function withDutchTimes(value: unknown): unknown {
  if (value instanceof Date || (typeof value === "string" && UTC_TEXT.test(value))) {
    return formatDutchDateTime(value, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }
  if (Array.isArray(value)) return value.map(withDutchTimes);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, withDutchTimes(v)]));
}

/** The rows after the first `skipped`, and how many there are in all. */
function rowsAfter(result: ToolRunResult, field: string, skipped: number): ToolRunResult {
  const data = result.data as Record<string, unknown>;
  const rows = data[field];
  // Asked about one chef or client the answer is no list.
  if (!Array.isArray(rows)) return result;
  return { ...result, data: { ...data, [field]: rows.slice(skipped) }, lists: [{ field, total: rows.length, skipped }] };
}

/** Keeps the input type for `run` and `describeAction`, and gives every moment in the answer as Dutch time. */
export function defineTool<I>(def: ToolDef<I>): ToolDef<I> {
  const { pages } = def;
  return {
    ...def,
    ...(pages && { input: (def.input as unknown as AnyZodObject).extend({ skip: skipField }) as unknown as ZodType<I> }),
    run: async (input, ctx) => {
      const answer = await def.run(input, ctx);
      const result = pages ? rowsAfter(answer, pages, (input as { skip?: number }).skip ?? 0) : answer;
      return { ...result, data: withDutchTimes(result.data) };
    },
  };
}

/** What the brain is told about a tool (no executable bits, no secrets). */
export type ToolSpec = {
  name: string;
  title: string;
  description: string;
  risk: RiskTier;
  /** JSON-Schema of the tool's input, for the LLM's function-calling API. */
  parameters: JsonSchema;
};

export type ToolRegistry = {
  get(name: string): AnyTool | undefined;
  list(): AnyTool[];
  specs(): ToolSpec[];
};

export function createRegistry(tools: readonly AnyTool[]): ToolRegistry {
  const map = new Map<string, AnyTool>();
  for (const t of tools) {
    if (map.has(t.name)) throw new Error(`Dubbele tool-naam in registry: ${t.name}`);
    map.set(t.name, t);
  }
  return {
    get: (name) => map.get(name),
    list: () => [...map.values()],
    specs: () =>
      [...map.values()].map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        risk: t.risk,
        parameters: zodToJsonSchema(t.input),
      })),
  };
}
