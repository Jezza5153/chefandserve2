/**
 * OpenAI as the brain of the assistant, until everything runs on Claude. A chat is kept in the
 * blocks of `./step`; here they become messages for the Chat Completions API, and the answer
 * becomes blocks again.
 */
import type { AiJob } from "@/lib/ai/config";
import type { Block, Frozen, StepAnswer, StepBrain, StepRequest, StopReason, WireMessage } from "@/lib/ai/runtime/step";
import { SupplierError, type SupplierErrorKind } from "@/lib/ai/runtime/supplier-error";

export type OpenAiTransport = (req: {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}) => Promise<{ status: number; json: unknown }>;

type Options = {
  key: string;
  /** For a test. */
  transport?: OpenAiTransport;
  /** Backoff (ms) per retry when it is busy. Default [400, 1200]. */
  retryDelaysMs?: number[];
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function extractApiError(json: unknown): string | null {
  const msg = (json as { error?: { message?: unknown } })?.error?.message;
  return typeof msg === "string" && msg.trim() ? msg : null;
}

/** An empty account answers with 429, like a busy moment. Only the code tells them apart. */
function kindOf(status: number, json: unknown): SupplierErrorKind {
  const error = (json as { error?: { code?: unknown; type?: unknown } })?.error;
  if (status === 402 || /quota|credit|billing|spend/.test(`${error?.code} ${error?.type}`)) return "no_credit";
  if (status === 401 || status === 403) return "bad_key";
  return status === 429 || status >= 500 ? "busy" : "refused";
}

/** A request may last five minutes. Long enough for a slow answer, short enough for the second model. */
const TIMEOUT_MS = 90_000;

const defaultFetchTransport: OpenAiTransport = async (req) => {
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  const signal = req.signal ? AbortSignal.any([req.signal, limit]) : limit;
  const r = await fetch(req.url, { method: "POST", headers: req.headers, body: req.body, signal });
  const json = await r.json().catch(() => {
    signal.throwIfAborted();
    return {};
  });
  return { status: r.status, json };
};

/** One call to OpenAI. Tries again when it is busy; every other failure is a `SupplierError` at once. */
export async function callOpenAi(
  { key, transport = defaultFetchTransport, retryDelaysMs = [400, 1200] }: Options,
  payload: Record<string, unknown> & { model: string },
  signal?: AbortSignal,
): Promise<Pick<StepAnswer, "model" | "content" | "stopReason" | "usage">> {
  const req = {
    url: "https://api.openai.com/v1/chat/completions",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(payload),
    signal,
  };
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const res = await transport(req).catch((err: unknown) => {
      signal?.throwIfAborted();
      if (err instanceof Error && err.name === "TimeoutError") throw new SupplierError("busy", "no answer in time");
      return { status: 503, json: { error: { message: err instanceof Error ? err.message : "no connection" } } };
    });
    if (res.status >= 200 && res.status < 300) return toAnswer(res.json as OpenAiResponse, payload.model);
    const kind = kindOf(res.status, res.json);
    const delay = retryDelaysMs[attempt];
    if (kind !== "busy" || delay === undefined) {
      throw new SupplierError(kind, extractApiError(res.json) ?? `status ${res.status}`);
    }
    await sleep(delay);
  }
}

/** A step the first model cannot do goes to the second model, once. */
export function createOpenAiBrain(options: Options & { modelFor: (job: AiJob) => string | null }): StepBrain {
  return {
    async step({ job, frozen, messages, last, onText, signal }: StepRequest) {
      const ask = (model: string) =>
        callOpenAi(
          options,
          {
            model,
            temperature: 0.2,
            max_completion_tokens: 2000,
            messages: toOpenAiMessages(frozen, messages),
            ...(frozen.tools.length > 0 && { tools: frozen.tools.flatMap(toOpenAiTool), tool_choice: last ? "none" : "auto" }),
          },
          signal,
        );
      const second = options.modelFor("fallback");
      const answer = await ask(options.modelFor(job)!).catch((err: unknown) => {
        const worthATry = err instanceof SupplierError && (err.kind === "busy" || err.kind === "refused");
        if (!second || !worthATry) throw err;
        console.warn(`[ai] this step goes to ${second}. ${err.message}`);
        return ask(second);
      });
      const text = textOf(answer.content);
      if (text) onText?.(text);
      return { ...answer, requestId: null };
    },
  };
}

type OpenAiMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: unknown;
  tool_calls?: { id: unknown; type: "function"; function: { name: unknown; arguments: string } }[];
};

const textOf = (blocks: Block[]) => blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n\n");

function toOpenAiMessages({ system }: Frozen, messages: WireMessage[]): OpenAiMessage[] {
  return [
    { role: "system", content: textOf(system) },
    ...messages.flatMap(({ role, content }): OpenAiMessage[] => {
      const text = textOf(content);
      if (role === "assistant") {
        const calls = content.filter((b) => b.type === "tool_use");
        const tool_calls = calls.map((b) => ({
          id: b.id,
          type: "function" as const,
          function: { name: b.name, arguments: JSON.stringify(b.input) },
        }));
        return [{ role, content: text || null, ...(tool_calls.length > 0 && { tool_calls }) }];
      }
      const results = content.filter((b) => b.type === "tool_result");
      return [
        ...results.map((b) => ({ role: "tool" as const, tool_call_id: b.tool_use_id, content: String(b.content) })),
        ...(text ? [{ role, content: text }] : []),
      ];
    }),
  ];
}

/** The search is a tool of Claude itself. */
const toOpenAiTool = (tool: Frozen["tools"][number]) =>
  "input_schema" in tool ? [{ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.input_schema } }] : [];

type OpenAiResponse = {
  choices?: {
    finish_reason?: string;
    message?: {
      content?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
  model?: string;
  usage?: {
    prompt_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens?: number;
  };
};

const STOPS: Record<string, StopReason> = { length: "max_tokens", content_filter: "refusal" };

function toAnswer({ choices, model, usage }: OpenAiResponse, asked: string) {
  const { message, finish_reason } = choices?.[0] ?? {};
  const calls = (message?.tool_calls ?? []).map((call, i): Block => {
    const { name = "", arguments: input } = call.function ?? {};
    return { type: "tool_use", id: call.id ?? `call_${i}`, name, input: parsed(input) };
  });
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    model: model ?? asked,
    content: [...(message?.content ? [{ type: "text", text: message.content }] : []), ...calls],
    stopReason: STOPS[finish_reason ?? ""] ?? (calls.length > 0 ? ("tool_use" as const) : ("end_turn" as const)),
    usage: usage
      ? [
          {
            model: model ?? asked,
            tokens: {
              input: (usage.prompt_tokens ?? 0) - cached,
              output: usage.completion_tokens ?? 0,
              cacheRead: cached,
              cacheWrite5m: 0,
              cacheWrite1h: 0,
            },
          },
        ]
      : [],
  };
}

/** Text that is no JSON goes on as it is: the gate refuses it, and the model hears that. */
function parsed(json: string | undefined): unknown {
  try {
    return JSON.parse(json || "{}");
  } catch {
    return json;
  }
}
