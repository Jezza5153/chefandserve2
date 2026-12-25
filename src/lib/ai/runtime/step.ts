/**
 * One call to a model, in words every supplier's brain and the chat store share.
 *
 * Messages and blocks have the shape of Claude's Messages API and are kept exactly as they were
 * sent and received: Claude refuses a conversation in which an earlier block was changed.
 */
import type { AiJob } from "@/lib/ai/config";
import type { Meters } from "@/lib/ai/prices";
import type { ClaudeToolDefinition, TOOL_SEARCH } from "@/lib/ai/runtime/tool-definitions";

/** A content block as it goes over the wire. Only `type` is sure; the rest is kept, not read. */
export type Block = { type: string } & Record<string, unknown>;

export type WireMessage = { role: "user" | "assistant"; content: Block[] };

/** The part of a conversation that never changes: the same bytes in every request of a thread. */
export type Frozen = {
  system: Block[];
  /** The search only for Claude, and only when some of the others are hidden. */
  tools: (ClaudeToolDefinition | typeof TOOL_SEARCH)[];
  betas: string[];
};

export type StopReason =
  | "end_turn"
  | "stop_sequence"
  | "tool_use"
  | "pause_turn"
  | "max_tokens"
  | "model_context_window_exceeded"
  | "refusal"
  | "schema_enforcement_failed";

export type StepRequest = {
  job: AiJob;
  frozen: Frozen;
  messages: WireMessage[];
  /** The last step of a question: the model has to answer now and may not call a tool. */
  last?: boolean;
  /** Text as it arrives. After `onReset` everything since the start of this step is void. */
  onText?: (delta: string) => void;
  onReset?: () => void;
  /** What half an answer cost that is thrown away: it broke off, or the person stopped. */
  onLost?: (usage: StepAnswer["usage"]) => void;
  signal?: AbortSignal;
};

export type StepAnswer = {
  /** The model that wrote the answer, which can be another one than was asked. */
  model: string;
  /** Exactly what came back. What may be stored or sent again is up to the store. */
  content: Block[];
  stopReason: StopReason;
  requestId: string | null;
  /** One line per model that worked on it, for the price. What `onLost` heard is not in here. */
  usage: { model: string; tokens: Meters }[];
};

export interface StepBrain {
  /** Throws a `SupplierError` when no model could answer. */
  step(request: StepRequest): Promise<StepAnswer>;
}
