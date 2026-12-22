/**
 * The words in which a test writes down what Claude answers, and how such an answer looks on the
 * wire. Used by ./fake-claude. Shapes: build-with-claude/streaming and api/errors in the docs.
 */
import { fallbacksOf, laterThanClaude55, refuse, type Block, type RequestBody } from "./fake-claude-rules";

// ── What a test writes ─────────────────────────────────────────────────────

/** Tokens. `input` is what the cache did not cover. */
type Usage = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
};
type Category = "cyber" | "bio" | "frontier_llm" | "cryptanalysis" | "reasoning_extraction" | "general_harms";
type Blocks = Block | Block[];

type Reply = {
  kind: "reply";
  blocks: Block[];
  stop: string;
  usage: Usage;
  category?: Category | null;
  fallback?: { to: string; category: Category; before: Block[]; declined: Usage };
  /** The older model that answers from the start. */
  servedBy?: string;
  /** What goes wrong while the answer is on its way. */
  trouble?: "error event" | "broken connection" | "silence";
  errorType?: string;
};
type Failure = {
  kind: "failure";
  /** Null when there is no answer at all. */
  status: number | null;
  type: string;
  message: string;
  code?: string;
  headers?: Record<string, string>;
};
type Mark = { kind: "mark"; mark: "new conversation" | "change meant" };
export type Answer = Reply | Failure;
/** One line of a script. A block, or a list of blocks, is an ordinary answer. */
export type Step = Blocks | Answer | Mark;

export const says = (text: string): Block => ({ type: "text", text });
/** A tool call. Without an id the calls of a script are numbered: toolu_1, toolu_2. */
export const calls = (name: string, input: Record<string, unknown> = {}, id?: string): Block => ({
  type: "tool_use",
  ...(id ? { id } : {}),
  name,
  input,
});
/** A signed thinking block. Empty, as Claude sends it by default. */
export const thinks = (summary = ""): Block => ({ type: "thinking", thinking: summary });

const ended = (stop: string) => (blocks: Blocks, usage: Usage = {}): Reply => {
  return { kind: "reply", blocks: [blocks].flat(), stop, usage };
};
/** An ordinary answer with its token counts. */
export const replies = (blocks: Blocks, usage: Usage = {}): Reply => {
  const list = [blocks].flat();
  return ended(list.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn")(list, usage);
};
/** Claude pauses while it works with a server tool. The app sends the answer back to go on. */
export const pauses = ended("pause_turn");
/** `max_tokens` is reached. A tool call at the end of the blocks is cut off halfway. */
export const runsOutOfTokens = ended("max_tokens");
/** The conversation no longer fits. A tool call at the end of the blocks is cut off halfway. */
export const runsOutOfContext = ended("model_context_window_exceeded");
/** The answer does not fit the strict schema. A tool call at the end of the blocks is cut off halfway. */
export const failsSchema = (blocks: Blocks = [], usage: Usage = {}) => ended("schema_enforcement_failed")(blocks, usage);
export const refuses = (category: Category | null = null, blocks: Blocks = [], usage: Usage = {}): Reply => ({
  ...ended("refusal")(blocks, usage),
  category,
});
/**
 * The requested model refuses and an older one answers. `before` is what the first model had
 * already said: a streamed answer keeps it, an answer in one piece leaves it out.
 */
export const fallsBack = (
  blocks: Blocks,
  how: {
    to: string;
    category?: "cyber" | "bio" | "frontier_llm" | "cryptanalysis";
    before?: Blocks;
    declined?: Usage;
    usage?: Usage;
  },
): Reply => ({
  ...replies(blocks, how.usage),
  fallback: {
    to: how.to,
    category: how.category ?? "cyber",
    before: [how.before ?? []].flat(),
    declined: how.declined ?? {},
  },
});
/**
 * A later question after `fallsBack`: it often goes straight to the older model. There is no
 * `fallback` block then, only `model` and `usage.iterations` show who answered.
 */
export const staysWith = (servedBy: string, blocks: Blocks, usage: Usage = {}): Reply => ({
  ...replies(blocks, usage),
  servedBy,
});

const interrupted = (trouble: Reply["trouble"]) => (blocks: Blocks = []): Reply => ({ ...replies(blocks), trouble });
/** The connection is lost halfway the last block. */
export const breaksOff = interrupted("broken connection");
/** Nothing more comes, halfway the last block, until the caller stops the request. */
export const fallsSilent = interrupted("silence");
/** An error halfway the last block, while the status was already 200. Only in a stream. */
export const failsHalfway = (blocks: Blocks = [], errorType = "overloaded_error"): Reply => ({
  ...interrupted("error event")(blocks),
  errorType,
});

const failure = (status: number | null, type: string, message: string, more: Partial<Failure> = {}): Failure => {
  return { kind: "failure", status, type, message, ...more };
};
/** An error instead of an answer. */
export const fails = {
  usageLimit: failure(
    400,
    "invalid_request_error",
    "You have reached your specified API usage limits. You will regain access on 2030-01-01 at 00:00 UTC.",
  ),
  otherConversation: failure(
    400,
    "invalid_request_error",
    "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. " +
      'Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block".',
  ),
  badKey: failure(401, "authentication_error", "There is an issue with your credential."),
  noCredit: failure(402, "billing_error", "There is an issue with your billing or payment information."),
  forbidden: failure(403, "permission_error", "Your API key does not have permission to use the specified resource."),
  /** With a number the service says how many seconds to wait. The library waits that long. */
  tooManyRequests: (retryAfter?: number): Failure =>
    failure(429, "rate_limit_error", "This request would exceed your organization's rate limit.", {
      headers: retryAfter === undefined ? {} : { "retry-after": String(retryAfter) },
    }),
  /** The monthly limit that comes with the account. Has no retry-after. */
  spendLimit: failure(429, "rate_limit_error", "You have reached your API usage limits: the monthly threshold.", {
    code: "enforced_spend_limit_reached",
  }),
  server: failure(500, "api_error", "Internal server error"),
  timeout: failure(504, "timeout_error", "The request timed out while processing."),
  overloaded: failure(529, "overloaded_error", "Overloaded"),
  /** No answer at all. */
  connection: failure(null, "", "fetch failed"),
};

/** The next request starts a conversation of its own. */
export const newConversation: Mark = { kind: "mark", mark: "new conversation" };
/** The next request may differ from what the conversation held before. */
export const changeMeant: Mark = { kind: "mark", mark: "change meant" };

// ── How it goes over the wire ──────────────────────────────────────────────

/** Every line as a reply, failure or mark, with the ids and signatures filled in. */
export function prepare(script: Step[]): Array<Answer | Mark> {
  let called = 0;
  let thought = 0;
  const signed = (block: Block): Block => {
    if (block.type === "tool_use" && !block.id) return { ...block, id: `toolu_${++called}` };
    if (block.type === "thinking" && !block.signature) return { ...block, signature: `signature_${++thought}` };
    return block;
  };
  return script.map((step) => {
    const line = "kind" in step ? (step as Answer | Mark) : replies(step as Blocks);
    if (line.kind !== "reply") return line;
    const { fallback } = line;
    return {
      ...line,
      fallback: fallback && { ...fallback, before: fallback.before.map(signed) },
      blocks: line.blocks.map(signed),
    };
  });
}

const cacheWrites = (u: Usage) => ({
  ephemeral_5m_input_tokens: u.cacheWrite5m ?? 0,
  ephemeral_1h_input_tokens: u.cacheWrite1h ?? 0,
});
const tokens = (u: Usage) => ({
  input_tokens: u.input ?? 10,
  cache_creation_input_tokens: (u.cacheWrite5m ?? 0) + (u.cacheWrite1h ?? 0),
  cache_read_input_tokens: u.cacheRead ?? 0,
  output_tokens: u.output ?? 5,
});

type Event = { type: string; [field: string]: unknown };
/** `cut`: the block ends too early. `open`: the same, and the service never closes it. */
type Part = "whole" | "cut" | "open";

function blockEvents(block: Block, index: number, part: Part): Event[] {
  const start = (content_block: Block): Event => ({ type: "content_block_start", index, content_block });
  const deltas = (type: string, field: string, value: string): Event[] => {
    const letters = [...value];
    const middle = Math.ceil(letters.length / 2);
    const pieces = [letters.slice(0, middle).join("")];
    if (part === "whole" && middle < letters.length) pieces.push(letters.slice(middle).join(""));
    return pieces.map((piece) => ({ type: "content_block_delta", index, delta: { type, [field]: piece } }));
  };
  const events = ((): Event[] => {
    switch (block.type) {
      case "text":
        return [start({ ...block, text: "" }), ...deltas("text_delta", "text", String(block.text))];
      case "thinking": {
        const signature = { type: "signature_delta", signature: block.signature };
        return [
          start({ type: "thinking", thinking: "", signature: "" }),
          ...deltas("thinking_delta", "thinking", String(block.thinking)),
          ...(part === "whole" ? [{ type: "content_block_delta", index, delta: signature }] : []),
        ];
      }
      case "tool_use":
      case "server_tool_use":
        return [
          start({ ...block, input: {} }),
          { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: "" } },
          ...deltas("input_json_delta", "partial_json", JSON.stringify(block.input)),
        ];
      default:
        return [start(block)];
    }
  })();
  return part === "open" ? events : [...events, { type: "content_block_stop", index }];
}

const sse = (event: Event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

type Rendered = {
  /** The answer in one piece. */
  message: Record<string, unknown>;
  /** The same answer as server-sent events, up to where something goes wrong. */
  events: string[];
  /** What the app holds afterwards: every block that is complete. */
  given: Block[];
};

export function render(reply: Reply, body: RequestBody, id: string): Rendered {
  const { blocks, stop, usage, fallback, trouble } = reply;
  const older = fallback?.to ?? reply.servedBy;
  if (older) checkFallback(older, body);
  if (trouble === "error event" && !body.stream) {
    refuse("stream", "this prepared error only exists in a streamed answer", "build-with-claude/streaming");
  }

  // A strict call that is cut off stays open in a stream, and is left out of an answer in one piece.
  const last = blocks.at(-1);
  const early = !["tool_use", "end_turn", "pause_turn"].includes(stop);
  const cutCall = early && last?.type === "tool_use" ? last : null;
  const strict = body.tools?.find((t) => t.name === cutCall?.name)?.strict && laterThanClaude55(body.model);
  const complete = cutCall ? blocks.slice(0, -1) : blocks;
  const halfCall = cutCall && !strict ? [{ ...cutCall, input: withoutLastField(cutCall.input) }] : [];

  const handover: Block[] = fallback
    ? [
        {
          type: "fallback",
          from: { model: body.model },
          to: { model: fallback.to },
          trigger: { type: "refusal", category: fallback.category },
        },
      ]
    : [];
  const declined = fallback
    ? [{ type: "message", model: body.model, ...tokens({ output: 0, ...fallback.declined }) }]
    : [];
  const iterations = older ? [...declined, { type: "fallback_message", model: older, ...tokens(usage) }] : null;
  const message = {
    id,
    type: "message",
    role: "assistant",
    model: older ?? body.model,
    content: [...handover, ...complete, ...halfCall],
    stop_reason: stop,
    stop_sequence: null,
    stop_details:
      stop === "refusal"
        ? { type: "refusal", category: reply.category, explanation: reply.category && "This request was declined." }
        : null,
    usage: { ...tokens(usage), cache_creation: cacheWrites(usage), iterations },
  };

  const before = fallback?.before ?? [];
  const streamed = [...before, ...handover, ...blocks];
  const opening = before.length > 0 ? { model: body.model, usage: fallback!.declined } : { model: message.model, usage };
  const events: Event[] = [
    {
      type: "message_start",
      message: {
        ...message,
        model: opening.model,
        content: [],
        stop_reason: null,
        stop_details: null,
        usage: {
          ...tokens(opening.usage),
          output_tokens: 1,
          cache_creation: cacheWrites(opening.usage),
          iterations: null,
        },
      },
    },
    { type: "ping" },
    ...streamed.flatMap((block, i) => {
      const isLast = i === streamed.length - 1;
      const part: Part = isLast && (trouble || (cutCall && strict)) ? "open" : isLast && cutCall ? "cut" : "whole";
      return blockEvents(block, i, part);
    }),
  ];
  if (trouble === "error event") {
    events.push({ type: "error", error: { type: reply.errorType, message: "The answer was interrupted." } });
  }
  if (!trouble) {
    events.push(
      {
        type: "message_delta",
        delta: { stop_reason: stop, stop_sequence: null, stop_details: message.stop_details },
        usage: { ...tokens(usage), iterations },
      },
      { type: "message_stop" },
    );
  }
  return {
    message,
    events: events.map(sse),
    given: body.stream ? [...before, ...handover, ...complete] : [...handover, ...complete],
  };
}

const withoutLastField = (input: unknown) => Object.fromEntries(Object.entries(input as object).slice(0, -1));

/** A model only takes over when the request asked for that. */
function checkFallback(to: string, { model, fallbacks }: RequestBody) {
  const page = "build-with-claude/refusals-and-fallback/server-side-fallback/requests";
  const allowed = fallbacks === "default" ? fallbacksOf(model) : (fallbacks ?? []).map((entry) => entry.model);
  if (!allowed.includes(to)) refuse("fallbacks", `do not let ${to} take over, as the prepared answer wants`, page);
}

export function errorBody({ type, message, code }: Omit<Failure, "kind" | "status">, requestId: string): string {
  const details = code ? { details: { error_code: code } } : {};
  return JSON.stringify({ type: "error", error: { type, message, ...details }, request_id: requestId });
}
