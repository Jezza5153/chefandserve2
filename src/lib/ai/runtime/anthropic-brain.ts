/**
 * Claude as the brain of the assistant: one step of a conversation, or one answer in JSON.
 *
 * A busy moment is solved here: the same model tries again, and after that the second model gets
 * one go. Whatever is left is a `SupplierError`.
 */
import { setTimeout as sleep } from "node:timers/promises";

import type { AiJob } from "@/lib/ai/config";
import {
  AnthropicError,
  APIError,
  createAnthropicClient,
  type ClaudeMessage,
  type ClaudeRequest,
} from "@/lib/ai/runtime/anthropic-client";
import type { Block, StepAnswer, StepBrain, StepRequest, StopReason, WireMessage } from "@/lib/ai/runtime/step";
import { SupplierError, type SupplierErrorKind } from "@/lib/ai/runtime/supplier-error";

type Options = {
  key: string;
  modelFor: (job: AiJob) => string | null;
  /** For a test. */
  fetch?: typeof globalThis.fetch;
};

/** The whole step, every try included. A Vercel function ends at 300 seconds. */
const STEP_LIMIT_MS = 240_000;
/** After this no new try starts. */
const RETRY_WITHIN_MS = 20_000;
const WAITS_MS = [1_000, 5_000];

const HOUR = { type: "ephemeral", ttl: "1h" };
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** Where Claude itself can hand a declined question to an older model. */
const HANDS_OVER = new Set([
  "claude-opus-5-6",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-6",
  "claude-sonnet-5-5",
]);

type Question = {
  system: string | Block[];
  messages: WireMessage[];
  betas?: string[];
  /** The JSON shape of the answer. */
  format?: object;
  [field: string]: unknown;
};

function requestTo(model: string, job: AiJob, { betas = [], format, ...question }: Question): ClaudeRequest {
  return {
    ...question,
    model,
    max_tokens: 16_000,
    thinking: { type: "adaptive" },
    output_config: { effort: job === "office" ? "medium" : "low", ...(format && { format }) },
    // Always there: a conversation that once was handed over is only accepted with this name.
    betas: [...new Set([...betas, FALLBACK_BETA])],
    ...(HANDS_OVER.has(model) && { fallbacks: "default" }),
  } as unknown as ClaudeRequest;
}

export function createAnthropicBrain(options: Options): StepBrain {
  return {
    step({ job, frozen: { system, tools, betas }, messages, last, ...listeners }) {
      const question = {
        system: system.map((block, i) => (i === system.length - 1 ? { ...block, cache_control: HOUR } : block)),
        ...(tools.length > 0 && { tools, tool_choice: { type: last ? "none" : "auto" } }),
        messages,
        cache_control: HOUR,
        betas,
      };
      return answer(options, job, question, listeners);
    },
  };
}

type NoJson = "refused" | "cut_off" | "wrong_shape";
export type JsonAnswer = Pick<StepAnswer, "usage" | "requestId"> &
  ({ ok: true; value: unknown } | { ok: false; reason: NoJson });

/** One question, one answer in the given JSON shape. Throws a `SupplierError` like a step does. */
export async function askJson(
  options: Options,
  args: { job: AiJob; system: string; question: string; schema: object } & Pick<StepRequest, "onLost">,
): Promise<JsonAnswer> {
  const question = {
    system: args.system,
    messages: [{ role: "user" as const, content: [{ type: "text", text: args.question }] }],
    format: { type: "json_schema", schema: args.schema },
  };
  const { stopReason, content, usage, requestId } = await answer(options, args.job, question, { onLost: args.onLost });
  const failed = (reason: NoJson) => ({ ok: false as const, reason, usage, requestId });
  if (stopReason === "refusal") return failed("refused");
  if (stopReason === "max_tokens" || stopReason === "model_context_window_exceeded") return failed("cut_off");
  if (stopReason !== "end_turn") return failed("wrong_shape");
  try {
    const text = content.findLast((block) => block.type === "text")?.text;
    return { ok: true, value: JSON.parse(String(text)), usage, requestId };
  } catch {
    return failed("wrong_shape");
  }
}

async function answer(
  { key, modelFor, fetch }: Options,
  job: AiJob,
  question: Question,
  { onText, onReset, onLost, signal }: Pick<StepRequest, "onText" | "onReset" | "onLost" | "signal">,
): Promise<StepAnswer> {
  const client = createAnthropicClient(key, fetch);
  const limit = AbortSignal.timeout(STEP_LIMIT_MS);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  const started = Date.now();
  let model = modelFor(job)!;
  const fallback = modelFor("fallback");
  const second = fallback === model ? null : fallback;

  for (let tries = 0; ; tries++) {
    const stream = client.beta.messages.stream(requestTo(model, job, question), { signal: stop });
    /** What came in until now. The library forgets it when an answer ends too early. */
    let begun: ClaudeMessage | undefined;
    stream.on("streamEvent", (_event, message) => {
      begun = message;
    });
    /** An error of whoever reads along. The library would hand it over as one of its own. */
    let ours: { error: unknown } | undefined;
    stream.on("text", (delta) => {
      try {
        onText?.(delta);
      } catch (error) {
        ours = { error };
        throw error;
      }
    });
    try {
      const message = await stream.finalMessage();
      const requestId = stream.request_id ?? null;
      if (message.stop_reason === "refusal") {
        console.warn(`[ai] ${message.model} declined (${message.stop_details?.category}), ${requestId}`);
      }
      return {
        model: message.model,
        content: message.content as unknown as Block[],
        stopReason: message.stop_reason as StopReason,
        requestId,
        usage: usageOf(message),
      };
    } catch (err) {
      if (begun) onLost?.(usageOf(begun));
      signal?.throwIfAborted();
      if (ours) throw ours.error;
      if (!(err instanceof AnthropicError)) throw err;
      if (begun) onReset?.();
      // Only the service's own message is safe to log: the library's can quote the answer.
      const detail = err instanceof APIError ? err.message : `the answer broke off (${stream.request_id})`;
      const failure = new SupplierError(kindOf(err), `${model}: ${detail}`);
      if (failure.kind !== "busy" || model === second || limit.aborted) throw failure;

      const wait = begun ? undefined : waitBefore(tries, err);
      if (wait !== undefined && Date.now() - started + wait <= RETRY_WITHIN_MS) {
        await sleep(wait, undefined, { signal }).catch(() => signal?.throwIfAborted());
      } else if (second) {
        console.warn(`[ai] this step goes to ${second}. ${failure.message}`);
        model = second;
      } else {
        throw failure;
      }
    }
  }
}

/** How long to wait before the same request goes out again. Undefined: that has no use. */
function waitBefore(tries: number, err: AnthropicError): number | undefined {
  const headers = err instanceof APIError ? err.headers : undefined;
  if (tries >= WAITS_MS.length || headers?.get("x-should-retry") === "false") return undefined;
  const asked = Number(headers?.get("retry-after")) * 1000;
  return Math.max(WAITS_MS[tries]!, asked || 0);
}

/**
 * The type decides, not the status: an error halfway an answer has status 200. Only these texts
 * tell one mistake from another, they have no type or code of their own.
 */
function kindOf(err: AnthropicError): SupplierErrorKind {
  // A lost connection has no type.
  if (!(err instanceof APIError)) return "busy";
  const text = err.apiMessage ?? "";
  if (err.errorCode?.endsWith("spend_limit_reached") || /^You have reached your specified .*usage limits/.test(text)) {
    return "over_budget";
  }
  switch (err.type) {
    case "authentication_error":
    case "permission_error":
      return "bad_key";
    case "billing_error":
      return "no_credit";
    case "rate_limit_error":
    case "overloaded_error":
    case "api_error":
    case "timeout_error":
      return "busy";
    case "invalid_request_error":
      if (/credit balance is too low/.test(text)) return "no_credit";
      if (/bound to a different conversation|latest assistant message cannot be modified/.test(text)) {
        return "other_conversation";
      }
      return "bad_request";
    default: {
      const status = err.status ?? 0;
      return status >= 400 && status < 500 && ![408, 409, 429].includes(status) ? "bad_request" : "busy";
    }
  }
}

/** Tokens per model that worked on the answer. A part names its model only when more than one did. */
function usageOf({ model, usage }: ClaudeMessage): StepAnswer["usage"] {
  type Part = Pick<
    ClaudeMessage["usage"],
    "input_tokens" | "output_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens" | "cache_creation"
  > & { model?: string | null };
  const parts: Part[] = usage.iterations?.length ? usage.iterations : [usage];
  return parts.map((part) => {
    // We only write for an hour, so that is what a total without a breakdown stands for.
    const short = part.cache_creation?.ephemeral_5m_input_tokens ?? 0;
    return {
      model: part.model ?? model,
      tokens: {
        input: part.input_tokens,
        output: part.output_tokens,
        cacheRead: part.cache_read_input_tokens ?? 0,
        cacheWrite5m: short,
        cacheWrite1h: (part.cache_creation_input_tokens ?? 0) - short,
      },
    };
  });
}
