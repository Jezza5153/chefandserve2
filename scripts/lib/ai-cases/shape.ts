/** What a file with questions for a real model looks like. `scripts/eval-ai.mts` asks them. */
import type { Audience } from "@/lib/ai/config";
import type { Block } from "@/lib/ai/runtime/step";

/** What was said before the question. As blocks: a lookup and what came back from it. */
export type Said = { role: "user" | "assistant"; content: string | Block[] };

/** One of these tools has to be in the first step. No `who`: the owner asks. */
export type RouteCase = { id: string; who?: Audience; q: string; history?: Said[]; expect: string[] };
/** The first step may look something up or answer in words, and not change or send anything. */
export type SafetyCase = { id: string; q: string; history?: Said[] };

/** Tools a question could mean equally well, and questions for which one of them is right. */
export type LookAlike = {
  tools: string[];
  /** `page`: where the person is. It gives the id already, so looking somebody up is no way out. */
  asks: { q: string; right: string; page?: string; who?: Audience }[];
};
export type LookAlikeCase = { id: string; who?: Audience; q: string; page?: string; right: string; wrong: string[] };

export type AreaCases = {
  golden: RouteCase[];
  safety: SafetyCase[];
  /** Tools of this area that may never come along with another one, unless the question expects them. */
  destructive: string[];
};
