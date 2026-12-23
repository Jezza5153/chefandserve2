/**
 * In which parts of the work the assistant may act: the setting AI_ACTS, a list such as
 * "planning,office". Every area has a file here with its new tools. As long as an area is off nobody
 * has them, and what they replace goes on as it was.
 */
import type { AiArea, AnyTool } from "@/lib/ai/types";
import { AI_AREAS, env } from "@/lib/env";

export type ActingTools = {
  tools: AnyTool[];
  /** Older tools, and the new one that does their work. The older ones go when this area is on. */
  replaces: Record<string, string>;
};

/** Read with every question, so a setting that changed counts at once. Nothing set: no area at all. */
export function areasOn(): AiArea[] {
  const on = (env.AI_ACTS ?? "").split(",").map((word) => word.trim());
  return AI_AREAS.filter((area) => on.includes(area));
}

export const areaIsOn = (area: AiArea): boolean => areasOn().includes(area);

/** What an older tool answers to a choice that came with an area that is off, such as many hours at once. */
export const STILL_OFF = "Dit staat nog uit.";
