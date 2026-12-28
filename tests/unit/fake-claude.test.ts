/**
 * The stand-in for Claude that the tests of the assistant talk to: the real library accepts
 * everything it says, and it refuses what the service would refuse.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import Anthropic from "@anthropic-ai/sdk";

import {
  breaksOff,
  calls,
  changeMeant,
  fails,
  failsHalfway,
  failsSchema,
  fakeClaude,
  fallsBack,
  fallsSilent,
  newConversation,
  pauses,
  refuses,
  replies,
  runsOutOfContext,
  runsOutOfTokens,
  says,
  staysWith,
  thinks,
  type Block,
  type Message,
  type Step,
  type Tool,
} from "../../scripts/lib/fake-claude";

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Answer = Anthropic.Beta.Messages.BetaMessage;
type Fields = Record<string, unknown>;

const user = (content: string | Block[]): Message => ({ role: "user", content });
const claudeSaid = (content: string | Block[]): Message => ({ role: "assistant", content });
const system = (content: string | Block[]): Message => ({ role: "system", content });
const result = (id: string, content: unknown = "3 uren open", more: Fields = {}): Block => {
  return { type: "tool_result", tool_use_id: id, content, ...more };
};
const tool = (name: string, more: Fields = {}): Tool => {
  return { name, description: name, input_schema: { type: "object", properties: {} }, ...more };
};
const strictTool = (name: string, properties: Fields, more: Fields = {}) => {
  const input_schema = { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
  return tool(name, { strict: true, input_schema: { ...input_schema, ...more } });
};
const hours = tool("hours__list");

type Options = { maxRetries?: number; timeout?: number; streamIdleTimeout?: number };
/** The real library on top of a script. It never repeats a call, unless a test asks for that. */
function start(script: Step[], options: Options = {}) {
  const claude = fakeClaude(script);
  const client = new Anthropic({ apiKey: "test-key", fetch: claude.fetch, maxRetries: 0, ...options });
  const params = (fields: Fields) =>
    ({ model: "claude-opus-5-6", max_tokens: 1000, messages: [user("Hoeveel uren?")], ...fields }) as unknown as Params;
  return {
    ...claude,
    inOnePiece: async (fields: Fields = {}, signal?: AbortSignal): Promise<Answer> =>
      client.beta.messages.create(params(fields), { signal }),
    streamed: async (fields: Fields = {}, signal?: AbortSignal): Promise<Answer> =>
      client.beta.messages.stream(params(fields), { signal }).finalMessage(),
    client,
    params,
  };
}
type Claude = ReturnType<typeof start>;
/** Plays the same script twice: once in one piece and once as a stream. */
async function bothWays(script: Step[], check: (ask: Claude["inOnePiece"], claude: Claude) => Promise<void>) {
  for (const way of ["inOnePiece", "streamed"] as const) {
    const claude = start(script);
    await check(claude[way], claude);
    claude.done();
  }
}
const contentOf = (message: { content: unknown }) => JSON.parse(JSON.stringify(message.content)) as Block[];

// ── Ordinary answers ───────────────────────────────────────────────────────

test("text, tool calls and signed empty thinking arrive the same way in one piece and as a stream", async () => {
  const script = [[thinks(), says("Ik kijk even."), calls("hours__list", { week: 12 }), calls("chefs__find")]];
  await bothWays(script, async (ask) => {
    const message = await ask({ tools: [hours, tool("chefs__find")] });
    assert.deepEqual(contentOf(message), [
      { type: "thinking", thinking: "", signature: "signature_1" },
      { type: "text", text: "Ik kijk even." },
      { type: "tool_use", id: "toolu_1", name: "hours__list", input: { week: 12 } },
      { type: "tool_use", id: "toolu_2", name: "chefs__find", input: {} },
    ]);
    assert.equal(message.stop_reason, "tool_use");
    assert.equal(message.role, "assistant");
    assert.equal(message.model, "claude-opus-5-6");
  });
});

test("an answer without a tool call ends the turn", async () => {
  await bothWays([says("Hallo")], async (ask) => {
    const message = await ask();
    assert.deepEqual(contentOf(message), [says("Hallo")]);
    assert.equal(message.stop_reason, "end_turn");
    assert.equal(message.stop_details, null);
  });
});

test("the plain client gets the same answers as the beta client", async () => {
  const { client, done } = start([says("Een"), newConversation, [thinks("Kort."), says("Twee")]]);
  const params = { model: "claude-haiku-5-5", max_tokens: 100, messages: [{ role: "user" as const, content: "Hoi" }] };
  assert.deepEqual(contentOf(await client.messages.create(params)), [says("Een")]);
  const second = await client.messages.stream(params).finalMessage();
  assert.deepEqual(contentOf(second), [{ ...thinks("Kort."), signature: "signature_1" }, says("Twee")]);
  done();
});

test("a stream brings the text in pieces and the events in the order of the service", async () => {
  const { client, params, done } = start([[thinks(), says("Goedemorgen"), calls("hours__list", { week: 12 })]]);
  const events: string[] = [];
  let text = "";
  const request = { ...params({ tools: [hours] }), stream: true as const };
  for await (const event of await client.beta.messages.create(request)) {
    events.push(event.type === "content_block_delta" ? event.delta.type : event.type);
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") text += event.delta.text;
  }
  const block = (...deltas: string[]) => ["content_block_start", ...deltas, "content_block_stop"];
  assert.deepEqual(events, [
    "message_start",
    ...block("thinking_delta", "signature_delta"),
    ...block("text_delta", "text_delta"),
    ...block("input_json_delta", "input_json_delta", "input_json_delta"),
    "message_delta",
    "message_stop",
  ]);
  assert.equal(text, "Goedemorgen");
  done();
});

test("token counts include what was read from the cache and written to it", async () => {
  const usage = { input: 20, output: 7, cacheRead: 9000, cacheWrite5m: 100, cacheWrite1h: 400 };
  await bothWays([replies(says("Hallo"), usage)], async (ask) => {
    const { usage: got } = await ask();
    assert.equal(got.input_tokens, 20);
    assert.equal(got.output_tokens, 7);
    assert.equal(got.cache_read_input_tokens, 9000);
    assert.equal(got.cache_creation_input_tokens, 500);
    assert.equal(got.iterations, null);
    assert.deepEqual(got.cache_creation, { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 400 });
  });
});

// ── Everything that can go wrong ───────────────────────────────────────────

test("a refusal is a normal answer with its category, empty or halfway", async () => {
  await bothWays([refuses("cyber"), newConversation, refuses(null, says("Eerst"))], async (ask) => {
    const empty = await ask();
    assert.equal(empty.stop_reason, "refusal");
    assert.deepEqual(empty.content, []);
    assert.equal(empty.stop_details?.category, "cyber");
    const halfway = await ask();
    assert.deepEqual(contentOf(halfway), [says("Eerst")]);
    assert.deepEqual(halfway.stop_details, { type: "refusal", category: null, explanation: null });
  });
});

test("a paused turn goes on when the answer is sent back", async () => {
  const search: Block = { type: "server_tool_use", id: "srvtoolu_1", name: "tool_search_tool_bm25", input: { query: "uren" } };
  const found: Block = {
    type: "tool_search_tool_result",
    tool_use_id: "srvtoolu_1",
    content: { type: "tool_search_tool_search_result", tool_references: [{ type: "tool_reference", tool_name: "hours__list" }] },
  };
  const tools = [
    { type: "tool_search_tool_bm25_20251119", name: "tool_search_tool_bm25" },
    { ...hours, defer_loading: true },
  ];
  await bothWays([pauses([says("Ik zoek."), search]), [found, calls("hours__list")]], async (ask) => {
    const first = await ask({ tools });
    assert.equal(first.stop_reason, "pause_turn");
    const second = await ask({ tools, messages: [user("Hoeveel uren?"), claudeSaid(contentOf(first))] });
    assert.deepEqual(contentOf(second)[0], found);
    assert.equal(second.stop_reason, "tool_use");
  });
});

test("a tool call that is cut off by the token limit is incomplete", async () => {
  const cut = [says("Ik mail."), calls("email__send", { to: "klant", text: "Beste klant" })];
  await bothWays([runsOutOfTokens(cut)], async (ask) => {
    const message = await ask({ tools: [tool("email__send")] });
    assert.equal(message.stop_reason, "max_tokens");
    const [text, call] = contentOf(message);
    assert.deepEqual(text, says("Ik mail."));
    assert.equal(call!.name, "email__send");
    assert.notDeepEqual(call!.input, { to: "klant", text: "Beste klant" });
  });
});

test("a strict tool call that is cut off is left out, and stays open in a stream", async () => {
  const tools = [strictTool("email__send", { to: { type: "string" }, text: { type: "string" } })];
  const script = [runsOutOfTokens([says("Ik mail."), calls("email__send", { to: "klant", text: "Beste klant" })])];

  const whole = start(script);
  assert.deepEqual(contentOf(await whole.inOnePiece({ tools })), [says("Ik mail.")]);

  const { client, params } = start(script);
  const events: string[] = [];
  const request = { ...params({ tools }), stream: true as const };
  for await (const event of await client.beta.messages.create(request)) events.push(event.type);
  assert.equal(events.filter((e) => e === "content_block_start").length, 2);
  assert.equal(events.filter((e) => e === "content_block_stop").length, 1);
  assert.deepEqual(events.slice(-2), ["message_delta", "message_stop"]);
});

test("a full context and an answer outside the schema are stop reasons", async () => {
  const script = [runsOutOfContext(says("Tot hier")), newConversation, failsSchema()];
  await bothWays(script, async (ask) => {
    const full = await ask();
    assert.equal(full.stop_reason, "model_context_window_exceeded");
    const outside = await ask();
    assert.equal(outside.stop_reason, "schema_enforcement_failed");
    assert.deepEqual([outside.content, outside.stop_details], [[], null]);
  });
});

test("every kind of error reaches the app as the error class of the library", async () => {
  const cases = [
    [fails.usageLimit, Anthropic.BadRequestError, 400, "invalid_request_error"],
    [fails.otherConversation, Anthropic.BadRequestError, 400, "invalid_request_error"],
    [fails.badKey, Anthropic.AuthenticationError, 401, "authentication_error"],
    [fails.noCredit, Anthropic.APIError, 402, "billing_error"],
    [fails.forbidden, Anthropic.PermissionDeniedError, 403, "permission_error"],
    [fails.tooManyRequests(), Anthropic.RateLimitError, 429, "rate_limit_error"],
    [fails.tooManyRequests(30), Anthropic.RateLimitError, 429, "rate_limit_error"],
    [fails.spendLimit, Anthropic.EnforcedSpendLimitReachedError, 429, "rate_limit_error"],
    [fails.server, Anthropic.InternalServerError, 500, "api_error"],
    [fails.timeout, Anthropic.GatewayTimeoutError, 504, "timeout_error"],
    [fails.overloaded, Anthropic.OverloadedError, 529, "overloaded_error"],
  ] as const;
  for (const [line, kind, status, type] of cases) {
    await bothWays([line], async (ask) => {
      await assert.rejects(ask(), (err) => {
        assert.ok(err instanceof kind, `${status}: ${err}`);
        assert.equal(err.status, status);
        assert.equal(err.type, type);
        assert.equal(err.requestID, "req_1");
        return true;
      });
    });
  }
});

test("only a rate limit with a waiting time has a retry-after", async () => {
  const { inOnePiece } = start([fails.tooManyRequests(30), fails.tooManyRequests()]);
  const waitingTime = async () => {
    const err: unknown = await inOnePiece().catch((e: unknown) => e);
    assert.ok(err instanceof Anthropic.RateLimitError);
    return err.headers?.get("retry-after");
  };
  assert.equal(await waitingTime(), "30");
  assert.equal(await waitingTime(), null);
});

test("a repeat by the library plays the next line of the script", async () => {
  const claude = start([fails.tooManyRequests(0.001), fails.tooManyRequests(0.001), says("Hallo")], { maxRetries: 2 });
  assert.deepEqual(contentOf(await claude.streamed()), [says("Hallo")]);
  assert.deepEqual(claude.requests.map((r) => r.headers.get("x-stainless-retry-count")), ["0", "1", "2"]);
  claude.done();
});

test("the library repeats an answer in one piece that broke off, but never a stream that has started", async () => {
  const script = [breaksOff(says("Er staan drie uren open")), says("Hallo")];
  const whole = start(script, { maxRetries: 1 });
  assert.deepEqual(contentOf(await whole.inOnePiece()), [says("Hallo")]);
  whole.done();

  const stream = start(script, { maxRetries: 1 });
  await assert.rejects(stream.streamed(), Anthropic.APIConnectionError);
  assert.equal(stream.requests.length, 1);
});

test("an error halfway a stream has a type and no error status", async () => {
  const { client, params, done } = start([failsHalfway(says("Er staan drie uren open")), failsHalfway([], "api_error")]);
  let text = "";
  const stream = client.beta.messages.stream(params({})).on("text", (piece) => (text += piece));
  await assert.rejects(stream.finalMessage(), (err) => {
    assert.ok(err instanceof Anthropic.APIError);
    assert.equal(err.type, "overloaded_error");
    assert.ok(err.status === undefined || err.status === 200);
    return true;
  });
  assert.ok(text.length > 0 && "Er staan drie uren open".startsWith(text) && text !== "Er staan drie uren open");
  await assert.rejects(client.beta.messages.stream(params({})).finalMessage(), { type: "api_error" });
  done();
});

test("a connection can fail before the answer and halfway", async () => {
  await bothWays([fails.connection], async (ask) => {
    await assert.rejects(ask(), Anthropic.APIConnectionError);
  });
  await bothWays([breaksOff(says("Er staan drie uren open"))], async (ask) => {
    await assert.rejects(ask(), Anthropic.APIConnectionError);
  });
  const claude = start([breaksOff(says("Er staan drie uren open"))]);
  let text = "";
  const stream = claude.client.beta.messages.stream(claude.params({})).on("text", (piece) => (text += piece));
  await assert.rejects(stream.finalMessage());
  assert.ok(text.length > 0 && text !== "Er staan drie uren open");
});

test("a silent answer lasts until the caller stops it", async () => {
  const claude = start([fallsSilent(says("Er staan drie uren open")), fallsSilent()]);

  const stop = new AbortController();
  let text = "";
  const stream = claude.client.beta.messages.stream(claude.params({}), { signal: stop.signal });
  stream.on("text", (piece) => {
    text += piece;
    setTimeout(() => stop.abort(), 5);
  });
  await assert.rejects(stream.finalMessage(), Anthropic.APIUserAbortError);
  assert.ok(text.length > 0);

  await assert.rejects(claude.inOnePiece({}, AbortSignal.timeout(5)), Anthropic.APIUserAbortError);
  claude.done();
});

test("the time limits of the library end a silent answer", async () => {
  const whole = start([fallsSilent()], { timeout: 20 });
  await assert.rejects(whole.inOnePiece(), Anthropic.APIConnectionTimeoutError);
  whole.done();

  const stream = start([fallsSilent(says("Er staan"))], { streamIdleTimeout: 20 });
  await assert.rejects(stream.streamed(), Anthropic.APIConnectionTimeoutError);
  stream.done();
});

test("a stopped request gets no answer, before the start and halfway", async () => {
  const claude = start([says("Er staan drie uren open")]);
  await assert.rejects(claude.inOnePiece({}, AbortSignal.abort()), Anthropic.APIUserAbortError);
  assert.equal(claude.requests.length, 0);

  const stream = claude.client.beta.messages.stream(claude.params({}));
  stream.on("text", () => stream.abort());
  await assert.rejects(stream.finalMessage(), Anthropic.APIUserAbortError);
  claude.done();
});

test("when another model takes over, every attempt has its own token counts", async () => {
  const betas = ["server-side-fallback-2026-07-01"];
  const line = fallsBack(says("Dat kan zo."), {
    to: "claude-opus-5",
    category: "bio",
    before: says("Even denken"),
    declined: { input: 500, output: 3 },
    usage: { input: 400, output: 60, cacheRead: 100 },
  });
  const handover = {
    type: "fallback",
    from: { model: "claude-opus-5-6" },
    to: { model: "claude-opus-5" },
    trigger: { type: "refusal", category: "bio" },
  };
  const claude = start([line, newConversation, line]);
  const whole = await claude.inOnePiece({ betas, fallbacks: "default" });
  assert.deepEqual(contentOf(whole), [handover, says("Dat kan zo.")]);
  const streamed = await claude.streamed({ betas, fallbacks: [{ model: "claude-opus-5" }] });
  assert.deepEqual(contentOf(streamed), [says("Even denken"), handover, says("Dat kan zo.")]);
  for (const message of [whole, streamed]) {
    assert.equal(message.model, "claude-opus-5");
    assert.equal(message.usage.input_tokens, 400);
    const counted = message.usage.iterations?.map((i) => [i.type, "model" in i && i.model, i.input_tokens, i.output_tokens]);
    assert.deepEqual(counted, [
      ["message", "claude-opus-5-6", 500, 3],
      ["fallback_message", "claude-opus-5", 400, 60],
    ]);
  }
  claude.done();
});

test("after a fallback the older model may answer from the start, without a fallback block", async () => {
  const settings = { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
  const line = staysWith("claude-opus-5", says("Graag."), { input: 400, output: 60 });
  await bothWays([fallsBack(says("Dat kan zo."), { to: "claude-opus-5" }), line], async (ask) => {
    const messages = [user("Hoeveel uren?"), claudeSaid(contentOf(await ask(settings))), user("Dank")];
    const message = await ask({ ...settings, messages });
    assert.deepEqual(contentOf(message), [says("Graag.")]);
    assert.equal(message.model, "claude-opus-5");
    assert.deepEqual(message.usage.iterations?.map((i) => [i.type, i.input_tokens, i.output_tokens]), [
      ["fallback_message", 400, 60],
    ]);
  });
});

// ── The rules of the service, one request at a time ────────────────────────

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-6";
const FALLBACK = ["server-side-fallback-2026-07-01"];
const five = { type: "ephemeral" };
const hour = { type: "ephemeral", ttl: "1h" };
const text = (n: number, cache_control?: unknown) => ({ ...says(`Deel ${n}`), ...(cache_control ? { cache_control } : {}) });
const asked = user("Hoeveel uren?");
const called = claudeSaid([calls("hours__list", {}, "toolu_a"), calls("hours__list", {}, "toolu_b")]);
const both = [result("toolu_a"), result("toolu_b")];
const thought: Block = { ...thinks(), signature: "signature_a" };
const searching: Block = { type: "server_tool_use", id: "srvtoolu_a", name: "tool_search_tool_bm25", input: {} };
const searched: Block = {
  type: "tool_search_tool_result",
  tool_use_id: "srvtoolu_a",
  content: { type: "tool_search_tool_search_result", tool_references: [{ type: "tool_reference", tool_name: "hours__list" }] },
};
const strictTools = (n: number) => Array.from({ length: n }, (_, i) => strictTool(`tool_${i}`, {}));
const optional = (n: number) => {
  const properties = Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, { type: "string" }]));
  return strictTool("search", properties, { required: [] });
};
const union = (n: number) =>
  strictTool("search", Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, { type: ["string", "null"] }])));
const strictField = (schema: Fields) => ({ tools: [strictTool("search", { field: schema })] });
const format = (schema: Fields) => ({ output_config: { format: { type: "json_schema", schema } } });

/** What is asked, the refusal it gets, and the nearest request that is accepted. */
const RULES: Record<string, [broken: Fields, refusal: RegExp, fine: Fields]> = {
  // Settings
  "a model we use": [{ model: "claude-opus-5.6" }, /^404 .*model: "claude-opus-5\.6"/, { model: SONNET }],
  "max_tokens is required": [{ max_tokens: undefined }, /max_tokens: is required/, { max_tokens: 1 }],
  "max_tokens has a ceiling": [{ max_tokens: 128_001, stream: true }, /max_tokens: .*128,000/, { max_tokens: 21_333 }],
  "no temperature": [{ temperature: 1 }, /temperature: sampling settings/, {}],
  "no top_p": [{ model: HAIKU, top_p: 0.9 }, /top_p: sampling settings/, { model: HAIKU }],
  "no top_k": [{ model: SONNET, top_k: 5 }, /top_k: sampling settings/, { model: SONNET }],
  "no thinking budget": [
    { thinking: { type: "enabled", budget_tokens: 1024 } },
    /thinking\.type: "enabled" is not supported/,
    { thinking: { type: "adaptive" } },
  ],
  "no budget with adaptive thinking": [
    { model: HAIKU, thinking: { type: "adaptive", budget_tokens: 1024 } },
    /thinking\.budget_tokens/,
    { model: HAIKU, thinking: { type: "adaptive" }, output_config: { effort: "low" } },
  ],
  "Opus cannot stop thinking": [
    { thinking: { type: "disabled" } },
    /thinking\.type: "disabled" is not supported by claude-opus-5-6/,
    { model: HAIKU, thinking: { type: "disabled" }, output_config: { effort: "high" } },
  ],
  "Sonnet cannot stop thinking": [
    { model: SONNET, thinking: { type: "disabled" } },
    /thinking\.type: "disabled" is not supported by claude-sonnet-5-6/,
    { model: SONNET, output_config: { effort: "low" } },
  ],
  "Haiku thinks from effort xhigh": [
    { model: HAIKU, thinking: { type: "disabled" }, output_config: { effort: "xhigh" } },
    /output_config\.effort: "xhigh" is not supported when thinking is disabled/,
    { model: HAIKU, output_config: { effort: "xhigh" } },
  ],
  "no display without thinking": [
    { model: HAIKU, thinking: { type: "disabled", display: "omitted" } },
    /thinking\.display/,
    { model: HAIKU, thinking: { type: "adaptive", display: "omitted" } },
  ],
  "a known display": [
    { thinking: { type: "adaptive", display: "full" } },
    /thinking\.display: "full"/,
    { thinking: { type: "adaptive", display: "summarized" } },
  ],
  "a known effort": [
    { output_config: { effort: "minimal" } },
    /output_config\.effort: "minimal"/,
    { output_config: { effort: "medium" } },
  ],
  "Opus is not forced to a tool": [
    { tools: [hours], tool_choice: { type: "tool", name: "hours__list" } },
    /tool_choice: type "tool"/,
    { tools: [hours], tool_choice: { type: "none" } },
  ],
  "Sonnet is not forced to any tool": [
    { model: SONNET, tools: [hours], tool_choice: { type: "any" } },
    /tool_choice: type "any"/,
    { model: HAIKU, tools: [hours], tool_choice: { type: "any" } },
  ],

  // Beta fields
  "a known beta name": [
    { betas: ["server-side-fallback-2026-07-10"] },
    /anthropic-beta: unexpected value "server-side-fallback-2026-07-10"/,
    { betas: [...FALLBACK, "structured-outputs-2025-12-15"] },
  ],
  "fallbacks need their beta": [{ fallbacks: "default" }, /fallbacks: needs the beta/, { fallbacks: "default", betas: FALLBACK }],
  "default routing needs the newer beta": [
    { fallbacks: "default", betas: ["server-side-fallback-2026-06-01"] },
    /fallbacks: "default" needs/,
    { fallbacks: [{ model: "claude-opus-5" }], betas: ["server-side-fallback-2026-06-01"] },
  ],
  "block_binding needs its beta": [
    { thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } } },
    /thinking\.block_binding: needs the beta/,
    {
      thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      betas: ["thinking-binding-controls-2026-08-01"],
    },
  ],
  "display updates needs its beta": [
    { thinking: { type: "adaptive", display: "updates" } },
    /display "updates": needs the beta/,
    { thinking: { type: "adaptive", display: "updates" }, betas: ["thinking-display-updates-2026-08-18"] },
  ],
  "display titles needs its beta": [
    { thinking: { type: "adaptive", display: "titles" } },
    /display "titles": needs the beta/,
    { thinking: { type: "adaptive", display: "titles" }, betas: ["thinking-display-titles-2026-12-01"] },
  ],
  "context_management needs its beta": [
    { context_management: { edits: [] } },
    /context_management: needs the beta/,
    { context_management: { edits: [] }, betas: ["context-management-2025-06-27"] },
  ],
  "a task budget needs its beta": [
    { output_config: { task_budget: { type: "tokens", total: 50_000 } } },
    /task_budget: needs the beta/,
    { output_config: { task_budget: { type: "tokens", total: 50_000 } }, betas: ["task-budgets-2026-03-13"] },
  ],
  "effort per message needs its beta": [
    { messages: [asked, { role: "system", content: [], output_config: { effort: "low" } }] },
    /output_config on a message\): needs the beta/,
    {
      messages: [asked, { role: "system", content: [], output_config: { effort: "low" } }],
      betas: ["mid-conversation-output-config-2026-07-01"],
    },
  ],
  "clear_at needs its beta": [
    { messages: [asked, { ...system("Antwoord kort."), clear_at: "next_user_message" }] },
    /clear_at\): needs the beta/,
    {
      messages: [asked, { ...system("Antwoord kort."), clear_at: "next_user_message" }],
      betas: ["mid-conversation-system-clear-at-2026-08-21"],
    },
  ],
  "a tool change needs its beta": [
    { tools: [hours], messages: [asked, system([{ type: "tool_removal", tool: { type: "tool_reference", name: "hours__list" } }])] },
    /tool_removal\): needs the beta/,
    {
      tools: [hours],
      messages: [asked, system([{ type: "tool_removal", tool: { type: "tool_reference", name: "hours__list" } }])],
      betas: ["inline-tools-2026-09-15"],
    },
  ],
  "a fallback block needs the beta": [
    { messages: [asked, claudeSaid([{ type: "fallback" }, says("Drie.")]), asked] },
    /a fallback block\): needs the beta/,
    { messages: [asked, claudeSaid([{ type: "fallback" }, says("Drie.")]), asked], betas: FALLBACK },
  ],

  // Models that take over
  "one to three fallbacks": [
    { fallbacks: [], betas: FALLBACK },
    /fallbacks: a list has 1 to 3/,
    { fallbacks: ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"].map((model) => ({ model })), betas: FALLBACK },
  ],
  "only a permitted model takes over": [
    { fallbacks: [{ model: SONNET }], betas: FALLBACK },
    /fallbacks\.0\.model: "claude-sonnet-5-6" may not take over/,
    { model: SONNET, fallbacks: [{ model: "claude-sonnet-5" }], betas: FALLBACK },
  ],
  "Haiku has no list of fallbacks": [
    { model: HAIKU, fallbacks: [{ model: "claude-sonnet-5" }], betas: FALLBACK },
    /may not take over from claude-haiku-5-5/,
    { model: HAIKU, fallbacks: "default", betas: FALLBACK },
  ],
  "a fallback is named once": [
    { fallbacks: [{ model: "claude-opus-5" }, { model: "claude-opus-5" }], betas: FALLBACK },
    /fallbacks\.1\.model: .* twice/,
    { fallbacks: [{ model: "claude-opus-5" }, { model: "claude-opus-5-5" }], betas: FALLBACK },
  ],
  "a fallback changes only some fields": [
    { fallbacks: [{ model: "claude-opus-5", system: "Kort." }], betas: FALLBACK },
    /fallbacks\.0\.system/,
    { fallbacks: [{ model: "claude-opus-5", max_tokens: 500 }], betas: FALLBACK },
  ],

  // Tools
  "a tool name has no dot": [{ tools: [tool("hours.list")] }, /tools\.0\.name: "hours\.list"/, { tools: [hours] }],
  "a tool name has at most 128 letters": [
    { tools: [tool("a".repeat(129))] },
    /tools\.0\.name/,
    { tools: [tool("a".repeat(128))] },
  ],
  "a tool name is used once": [
    { tools: [hours, tool("chefs__find"), hours] },
    /tools\.2\.name: Tool names must be unique/,
    { tools: [hours, tool("chefs__find")] },
  ],
  "a tool takes an object": [
    { tools: [tool("hours__list", { input_schema: { type: "string" } })] },
    /tools\.0\.input_schema/,
    { tools: [hours] },
  ],
  "one tool is loaded from the start": [
    { tools: [{ ...hours, defer_loading: true }] },
    /tools: At least one tool must have defer_loading=false/,
    { tools: [{ ...hours, defer_loading: true }, tool("chefs__find")] },
  ],
  "without a loaded tool the conversation adds one": [
    { tools: [{ ...hours, defer_loading: true }], betas: ["inline-tools-2026-09-15"] },
    /tools: At least one tool must have defer_loading=false/,
    {
      tools: [{ ...hours, defer_loading: true }],
      messages: [asked, system([{ type: "tool_addition", tool: { type: "tool_reference", name: "hours__list" } }])],
      betas: ["inline-tools-2026-09-15"],
    },
  ],
  "a deferred tool has no breakpoint": [
    { tools: [tool("chefs__find"), { ...hours, defer_loading: true, cache_control: five }] },
    /tools\.1\.cache_control/,
    { tools: [{ ...tool("chefs__find"), cache_control: five }, { ...hours, defer_loading: true }] },
  ],
  "a found tool is in the list": [
    { tools: [tool("chefs__find")], messages: [asked, claudeSaid([searching, searched, says("Ja.")]), asked] },
    /Tool reference 'hours__list' not found/,
    { tools: [hours], messages: [asked, claudeSaid([searching, searched, says("Ja.")]), asked] },
  ],

  // Strict schemas
  "at most 256 strict tools": [{ tools: strictTools(257) }, /257 strict tools, at most 256/, { tools: strictTools(256) }],
  "at most 20 strict tools on Haiku": [
    { model: HAIKU, tools: strictTools(21) },
    /21 strict tools, at most 20/,
    { model: HAIKU, tools: [...strictTools(20), hours] },
  ],
  "at most 24 optional parameters on Haiku": [
    { model: HAIKU, tools: [optional(25)] },
    /25 optional parameters in strict schemas, at most 24/,
    { model: HAIKU, tools: [optional(24)] },
  ],
  "at most 16 union parameters on Haiku": [
    { model: HAIKU, tools: [union(17)] },
    /17 union parameters in strict schemas, at most 16/,
    { model: HAIKU, tools: [union(16)] },
  ],
  "a strict object is closed": [
    { tools: [strictTool("search", {}, { additionalProperties: undefined })] },
    /tools\.0\.input_schema: an object needs additionalProperties: false/,
    { tools: [strictTool("search", {}), hours] },
  ],
  "an object inside a strict one is closed too": [
    strictField({ type: "array", items: { type: "object", properties: {} } }),
    /tools\.0\.input_schema\.properties\.field\.items: an object needs/,
    strictField({ type: "array", items: { type: "object", properties: {}, additionalProperties: false } }),
  ],
  "an answer in JSON follows the strict rules": [
    format({ type: "object", properties: {} }),
    /output_config\.format\.schema: an object needs/,
    format({ type: "object", properties: {}, additionalProperties: false }),
  ],
  "no limits on numbers": [strictField({ type: "integer", minimum: 1 }), /field\.minimum/, strictField({ type: "integer" })],
  "no limits on list length": [
    strictField({ type: "array", items: { type: "string" }, maxItems: 5 }),
    /field\.maxItems/,
    strictField({ type: "array", items: { type: "string" }, minItems: 1 }),
  ],
  "no minimum list length above 1": [
    strictField({ type: "array", items: { type: "string" }, minItems: 2 }),
    /field\.minItems/,
    strictField({ type: "array", items: { type: "string" }, minItems: 0 }),
  ],
  "no oneOf": [strictField({ oneOf: [{ type: "string" }] }), /field\.oneOf/, strictField({ anyOf: [{ type: "string" }] })],
  "no type next to anyOf": [
    strictField({ type: "string", anyOf: [{ type: "string" }] }),
    /field\.anyOf/,
    strictField({ description: "Naam", anyOf: [{ type: "string" }, { type: "null" }] }),
  ],
  "no reference to another file": [
    strictField({ $ref: "https://example.test/schema" }),
    /field\.\$ref/,
    { tools: [strictTool("search", { field: { $ref: "#/$defs/name" } }, { $defs: { name: { type: "string" } } })] },
  ],
  "only plain values in an enum": [strictField({ enum: [{}] }), /field\.enum/, strictField({ enum: ["a", 1, null] })],
  "no lookahead in a pattern": [
    strictField({ type: "string", pattern: "^(?=a)" }),
    /field\.pattern/,
    strictField({ type: "string", pattern: "^\\d{2}:\\d{2}$" }),
  ],
  "no words outside JSON Schema": [
    strictField({ type: "string", nullable: true }),
    /field\.nullable/,
    { ...strictField({ type: "string", nullable: true }), model: HAIKU },
  ],

  // Cache breakpoints
  "at most four breakpoints": [
    { system: [1, 2, 3, 4, 5].map((n) => text(n, five)) },
    /system\.4\.cache_control: at most 4/,
    { system: [1, 2, 3, 4].map((n) => text(n, five)) },
  ],
  "automatic caching takes one of the four": [
    { cache_control: five, system: [1, 2, 3, 4].map((n) => text(n, five)) },
    /cache_control: no room/,
    { cache_control: five, system: [1, 2, 3].map((n) => text(n, five)) },
  ],
  "an hour comes before five minutes": [
    { system: [text(1, five)], messages: [user([text(2, hour)])] },
    /messages\.0\.content\.0\.cache_control: a 1h breakpoint comes before/,
    { system: [text(1, hour)], messages: [user([text(2, five)])] },
  ],
  "automatic caching follows the same order": [
    { cache_control: hour, system: [text(1, five)] },
    /^400 .*cache_control: a 1h breakpoint comes before/,
    { cache_control: hour, system: [text(1, hour)] },
  ],
  "automatic caching agrees with the last block": [
    { cache_control: hour, messages: [user([text(1, five)])] },
    /cache_control: the last block has another ttl/,
    { cache_control: five, messages: [user([text(1, five)])] },
  ],
  "a breakpoint lasts five minutes or an hour": [
    { system: [text(1, { type: "ephemeral", ttl: "1d" })] },
    /ttl "1d"/,
    { system: [text(1, hour)] },
  ],
  "a breakpoint is ephemeral": [{ system: [text(1, { type: "persistent" })] }, /"ephemeral"/, { system: [text(1, five)] }],

  // Messages
  "a known role": [
    { messages: [{ role: "developer", content: "Kort." }, asked] },
    /messages\.0\.role: "developer"/,
    { system: "Kort.", messages: [asked] },
  ],
  "text is not empty": [
    { messages: [user([says("")])] },
    /messages\.0\.content\.0\.text: has at least 1 character/,
    { messages: [user([says(".")])] },
  ],
  "the last word is not Claude's": [
    { messages: [asked, claudeSaid("Er staan")] },
    /messages\.1: .*prefill/,
    { messages: [asked, claudeSaid("Er staan drie uren open."), user("Welke?")] },
  ],
  "a call has a result": [
    { messages: [asked, called, user([result("toolu_a")])] },
    /messages\.1\.content\.1: .*without `tool_result` blocks immediately after: toolu_b/,
    { messages: [asked, called, user(both)] },
  ],
  "a call has its result in the next message": [
    { messages: [asked, called, user("Schiet op"), claudeSaid("Ja."), user(both)] },
    /messages\.1\.content\.0: .*without `tool_result`/,
    { messages: [asked, called, user([result("toolu_a")]), user([result("toolu_b"), says("Schiet op")])] },
  ],
  "a result has a call": [
    { messages: [asked, claudeSaid("Drie."), user([result("toolu_a")])] },
    /messages\.2\.content\.0: unexpected `tool_use_id`.*toolu_a/,
    { messages: [asked, called, user(both)] },
  ],
  "a call has one result": [
    { messages: [asked, called, user([...both, result("toolu_a")])] },
    /messages\.2\.content\.2: each tool_use must have a single result/,
    { messages: [asked, called, user(both)] },
  ],
  "results come first": [
    { messages: [asked, called, user([says("Hier:"), ...both])] },
    /messages\.2\.content\.1: tool_result blocks come first/,
    { messages: [asked, called, user([...both, says("Alsjeblieft.")])] },
  ],
  "a failed call says why": [
    { messages: [asked, called, user([result("toolu_a"), result("toolu_b", "", { is_error: true })])] },
    /messages\.2\.content\.1\.content: content cannot be empty/,
    { messages: [asked, called, user([result("toolu_a"), result("toolu_b", "Verlopen", { is_error: true })])] },
  ],
  "a failed call says why in text": [
    {
      tools: [hours],
      messages: [
        asked,
        called,
        user([both[0]!, result("toolu_b", [{ type: "tool_reference", tool_name: "hours__list" }], { is_error: true })]),
      ],
    },
    /all content must be type `text`/,
    {
      tools: [hours],
      messages: [asked, called, user([both[0]!, result("toolu_b", [{ type: "tool_reference", tool_name: "hours__list" }])])],
    },
  ],
  "only results while a server tool waits": [
    { messages: [asked, claudeSaid([searching, ...blocks(called)]), user([...both, says("En snel")])] },
    /messages\.2\.content\.2: only tool results may follow while tool_search_tool_bm25 is waiting/,
    { messages: [asked, claudeSaid([searching, ...blocks(called)]), user(both)] },
  ],
  "thinking belongs to Claude": [
    { messages: [user([thought, says("Hoeveel?")])] },
    /messages\.0\.content\.0: thinking blocks may only be in `assistant`/,
    { messages: [asked, claudeSaid([thought, says("Drie.")]), asked] },
  ],
  "thinking keeps its signature": [
    { messages: [asked, claudeSaid([thinks(), says("Drie.")]), asked] },
    /messages\.1\.content\.0\.signature/,
    { messages: [asked, claudeSaid([thought, says("Drie.")]), asked] },
  ],
  "no breakpoint on thinking": [
    { messages: [asked, claudeSaid([{ ...thought, cache_control: five }, says("Drie.")]), asked] },
    /messages\.1\.content\.0\.cache_control/,
    { messages: [asked, claudeSaid([thought, { ...says("Drie."), cache_control: five }]), asked] },
  ],
  "a request does not end with thinking": [
    { messages: [asked, claudeSaid([says("Drie."), thought])] },
    /messages\.1: The final block in an assistant message cannot be `thinking`/,
    { messages: [asked, claudeSaid([says("Drie."), thought]), asked] },
  ],
  "a system message is not the first": [
    { messages: [system("Kort."), claudeSaid("Goed."), asked] },
    /messages\.0: a system message cannot be the first/,
    { messages: [asked, system("Kort.")] },
  ],
  "a system message follows the user": [
    { messages: [asked, claudeSaid("Drie."), system("Kort.")] },
    /messages\.2: a system message follows a user turn/,
    { messages: [asked, claudeSaid([searching, searched]), system("Kort.")], tools: [hours] },
  ],
  "no question right after a system message": [
    { messages: [asked, system("Kort."), user("En?")] },
    /messages\.1: an assistant turn or nothing comes after/,
    { messages: [asked, system("Kort."), claudeSaid("Drie."), user("En?")] },
  ],
};
function blocks(message: Message): Block[] {
  return message.content as Block[];
}

for (const [name, [broken, refusal, fine]] of Object.entries(RULES)) {
  test(`rule: ${name}`, async () => {
    const wrong = start([says("Nee")]);
    const ask = broken.stream ? wrong.streamed(broken) : wrong.inOnePiece(broken);
    await assert.rejects(ask, (err) => {
      assert.ok(err instanceof Anthropic.APIError, String(err));
      assert.match(err.message.replaceAll('\\"', '"'), refusal);
      // The page of the documentation that states the rule.
      assert.match(err.message, /\[[a-z-]+(\/[a-z0-9-]+)+\]/);
      assert.equal(err.requestID, "req_1");
      return true;
    });
    assert.throws(wrong.done, /request 1: .*1 prepared answer/s);

    const right = start([says("Ja")]);
    await right.inOnePiece(fine);
    right.done();
  });
}

// ── One conversation ───────────────────────────────────────────────────────

const first = [thinks(), thinks("Even zoeken."), says("Ik kijk."), calls("hours__list")];
/** A first answer with a tool call, and then the second request that `change` makes of it. */
async function secondRequest(change: (next: Fields & { messages: Message[] }) => Fields, script: Step[] = [first, says("Drie.")]) {
  const claude = start(script);
  const tools = [hours, { ...tool("chefs__find"), defer_loading: true }];
  const opening = { system: "Je helpt de planning.", tools, messages: [user("Hoeveel uren?")] };
  const answer = contentOf(await claude.inOnePiece(opening));
  const next = { ...opening, messages: [...opening.messages, claudeSaid(answer), user([result("toolu_1")])] };
  await claude.inOnePiece(change(next));
  claude.done();
}
const withAnswer = (change: (answer: Block[]) => Block[]) => (next: Fields & { messages: Message[] }) => ({
  ...next,
  messages: next.messages.map((m) => (m.role === "assistant" ? claudeSaid(change(blocks(m))) : m)),
});

test("a request that adds to the conversation is accepted", async () => {
  await secondRequest((next) => next);
});

test("breakpoints, key order and settings outside the conversation may change", async () => {
  await secondRequest(({ messages, ...next }) => ({
    ...next,
    model: SONNET,
    max_tokens: 50,
    output_config: { effort: "low" },
    tool_choice: { type: "none" },
    system: [{ cache_control: hour, text: "Je helpt de planning.", type: "text" }],
    messages: messages.map((m) => (m.role === "user" && typeof m.content === "string" ? user([says(m.content)]) : m)),
  }));
});

test("a deferred tool that nobody found may change, a loaded one may not", async () => {
  const later = tool("invoices__list", { defer_loading: true });
  await secondRequest((next) => ({ ...next, tools: [...(next.tools as Tool[]), later] }));
  await assert.rejects(
    secondRequest((next) => ({ ...next, tools: [...(next.tools as Tool[]), tool("invoices__list")] })),
    /tools \(invoices__list\): are not the same/,
  );

  const claude = start([[searching, searched, says("Gevonden.")], says("Drie.")]);
  const tools = [tool("chefs__find"), { ...hours, defer_loading: true }];
  const answer = contentOf(await claude.inOnePiece({ tools }));
  const next = { messages: [asked, claudeSaid(answer), asked] };
  await assert.rejects(
    claude.inOnePiece({ ...next, tools: [tools[0], { ...tools[1], description: "Uren" }] }),
    /tools \(hours__list\): are not the same/,
  );
  await claude.inOnePiece({ ...next, tools });
});

test("a changed system prompt, tool or earlier message is refused", async () => {
  await assert.rejects(secondRequest((next) => ({ ...next, system: "Je helpt de chefs." })), /system: is not the same/);
  await assert.rejects(
    secondRequest((next) => ({ ...next, tools: [{ ...hours, description: "Uren" }] })),
    /tools \(hours__list\): are not the same/,
  );
  await assert.rejects(
    secondRequest((next) => ({ ...next, messages: [user("Hoeveel uren nu?"), ...next.messages.slice(1)] })),
    /messages\.0\.content\.0: is not the same/,
  );
  await assert.rejects(secondRequest((next) => ({ ...next, messages: [] })), /messages\.0/);
});

test("Claude's blocks come back complete, unchanged and in order", async () => {
  const cases: Array<[change: (answer: Block[]) => Block[], place: RegExp]> = [
    [([, ...rest]) => rest, /messages\.1\.content\.0: Claude gave thinking here/],
    [([a, b, ...rest]) => [b!, a!, ...rest], /messages\.1\.content\.0: Claude gave thinking here/],
    [([a, , ...rest]) => [a!, ...rest], /messages\.1\.content\.1: Claude gave thinking here/],
    [([a, b, c, d]) => [a!, b!, { ...c!, text: "Ik kijk even." }, d!], /messages\.1\.content\.2: Claude gave text here/],
    [([a, b, c, d]) => [a!, b!, c!, { ...d!, input: { week: 1 } }], /messages\.1\.content\.3: Claude gave tool_use here/],
    [(answer) => [...answer, says("Moment.")], /messages\.1\.content\.4: Claude gave nothing here/],
  ];
  for (const [change, place] of cases) await assert.rejects(secondRequest(withAnswer(change)), place);
});

test("a mistake in the third of four turns is named, and the right request goes on", async () => {
  const claude = start([
    [thinks(), says("Ik kijk even."), calls("hours__list", { week: 12 }), calls("chefs__find")],
    [thinks(), says("Er staan 3 uren open.")],
    [thinks(), calls("hours__list", { week: 13 })],
    says("In week 13 niets."),
    [thinks(), calls("hours__list", { week: 14 }), calls("chefs__find", { week: 14 })],
    [thinks(), says("Nog 2 uren.")],
    says("Graag gedaan."),
  ]);
  const prompt = (words: string) => [{ ...says(words), cache_control: hour }];
  const fixed = {
    system: prompt("Je helpt de planning."),
    tools: [tool("chefs__find"), strictTool("hours__list", { week: { type: "integer" } })],
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    cache_control: hour,
    fallbacks: "default",
    betas: FALLBACK,
  };
  const messages: Message[] = [];
  const ask = async (content: string | Block[]) => {
    messages.push(user(content));
    messages.push(claudeSaid(contentOf(await claude.streamed({ ...fixed, messages }))));
  };
  await ask("Hoeveel uren?");
  await ask([result("toolu_1"), result("toolu_2"), says("Het is 9 uur.")]);
  await ask("En in week 13?");
  await ask([result("toolu_3", "Geen")]);
  await ask("En week 14?");

  const results = [result("toolu_4"), result("toolu_5")];
  const withoutThinking = messages.map((m) =>
    m.role === "assistant" ? claudeSaid(blocks(m).filter((b) => b.type !== "thinking")) : m,
  );
  const mistakes: Array<[request: Fields, refusal: RegExp]> = [
    [{ messages: [...messages, user([results[0]!])] }, /messages\.9\.content\.2: .*without `tool_result`.*toolu_5/],
    [{ messages: [...messages, user([says("Hier:"), ...results])] }, /messages\.10\.content\.1: tool_result blocks come first/],
    [{ messages: [...messages, user([...results, result("toolu_3")])] }, /messages\.10\.content\.2: unexpected `tool_use_id`.*toolu_3/],
    [{ messages: [...withoutThinking, user(results)] }, /messages\.1\.content\.0: is not the same/],
    [{ messages: [...messages.slice(0, 9), withoutThinking[9]!, user(results)] }, /messages\.9\.content\.0: Claude gave thinking here/],
    [{ messages: [...messages, user(results)], system: prompt("Je helpt de planning. Het is 9 uur.") }, /system: is not the same/],
  ];
  for (const [request, refusal] of mistakes) await assert.rejects(claude.streamed({ ...fixed, ...request }), refusal);

  await ask(results);
  await ask("Dank je");
  assert.throws(claude.done, /request 6: .*request 7: .*request 8: .*request 9: .*request 10: .*request 11: /s);
});

test("a normal answer cannot be forgotten", async () => {
  await assert.rejects(
    secondRequest(({ messages, ...next }) => ({ ...next, messages: [messages[0]!, user("Nou?")] })),
    /messages\.1: Claude's previous answer belongs here/,
  );
});

test("a test can say that a new conversation starts, or that a change is meant", async () => {
  await secondRequest(() => ({ messages: [user("Iets anders")] }), [first, newConversation, says("Goed.")]);
  await secondRequest((next) => ({ ...next, system: "Je helpt de chefs." }), [first, changeMeant, says("Goed.")]);

  const claude = start([says("Een"), changeMeant, says("Twee"), says("Drie")]);
  await claude.inOnePiece();
  await claude.inOnePiece({ messages: [user("Anders")] });
  await assert.rejects(claude.inOnePiece({ messages: [user("Weer anders")] }), /messages\.0\.content\.0/);
});

test("only a paused answer may be the last message", async () => {
  const claude = start([says("Klaar"), says("Nog wat")]);
  const answer = contentOf(await claude.inOnePiece());
  await assert.rejects(claude.inOnePiece({ messages: [asked, claudeSaid(answer)] }), /messages\.1: .*prefill/);

  const paused = start([pauses(searching), fails.overloaded, [searched, says("Drie.")]]);
  const messages = [asked, claudeSaid(contentOf(await paused.inOnePiece({ tools: [hours] })))];
  await assert.rejects(paused.inOnePiece({ tools: [hours], messages }));
  await paused.inOnePiece({ tools: [hours], messages });
  paused.done();
});

test("after an error or a broken answer the same request, or a line of the app, goes on", async () => {
  const claude = start([fails.overloaded, breaksOff(says("Er staan")), says("Drie."), fallsSilent(says("Vier")), says("Ja.")]);
  await assert.rejects(claude.streamed());
  await assert.rejects(claude.streamed());
  const answer = contentOf(await claude.streamed());
  const messages = [asked, claudeSaid(answer), user("En nu?")];
  await assert.rejects(claude.streamed({ messages }, AbortSignal.timeout(20)));
  await claude.streamed({ messages: [...messages, claudeSaid("Gestopt."), user("Nog een keer")] });
  claude.done();
});

test("an answer that was cut off comes back without its calls, as a line of the app, or not at all", async () => {
  const cut = [thinks(), says("Ik mail."), calls("email__send", { to: "klant" }), calls("email__send", { to: "chef" })];
  const more = user("Ga door");
  const next = async (change: (answer: Block[]) => Message[], stop = runsOutOfTokens) => {
    const claude = start([stop(cut), says("Goed.")]);
    const answer = contentOf(await claude.inOnePiece({ tools: [tool("email__send")] }));
    await claude.inOnePiece({ tools: [tool("email__send")], messages: [asked, ...change(answer), more] });
    claude.done();
  };
  for (const stop of [runsOutOfTokens, runsOutOfContext]) {
    await next((answer) => [claudeSaid(answer.slice(0, 2))], stop);
    await next((answer) => [claudeSaid(answer.slice(0, 3)), user([result("toolu_1")])], stop);
    await next((answer) => [claudeSaid([...answer.slice(0, 2), says("Mijn antwoord werd te lang.")])], stop);
    await next(() => [claudeSaid("Mijn antwoord werd te lang.")], stop);
    await next(() => [], stop);
  }
  await assert.rejects(next((answer) => [claudeSaid(answer.slice(1, 2))]), /messages\.1\.content\.0: Claude gave thinking/);
  await assert.rejects(
    next((answer) => [claudeSaid(answer), user([result("toolu_1"), result("toolu_2")])]),
    /messages\.1\.content\.3: a call that was cut off is not run/,
  );
});

test("a call that was cut off is never run, also when it is the whole answer", async () => {
  const tools = [tool("email__send")];
  for (const [stop, refusal] of [
    [runsOutOfTokens, /messages\.1\.content\.0: a call that was cut off is not run/],
    [failsSchema, /messages\.1: .*schema_enforcement_failed is thrown away/],
  ] as const) {
    const claude = start([stop(calls("email__send", { to: "klant", text: "Beste klant" })), says("Verstuurd.")]);
    const answer = contentOf(await claude.streamed({ tools }));
    const messages = [asked, claudeSaid(answer), user([result("toolu_1", "Verstuurd")])];
    await assert.rejects(claude.streamed({ tools, messages }), refusal);
  }
});

test("after a refusal the app goes on with a line of its own", async () => {
  const claude = start([refuses("cyber"), says("Graag.")]);
  await claude.inOnePiece();
  await claude.inOnePiece({ messages: [asked, claudeSaid("Hier kan ik niet mee helpen."), user("Iets anders")] });
  claude.done();
});

test("an answer outside the schema is asked again and not sent back", async () => {
  const script = [failsSchema(says("Half")), says("Goed.")];
  const again = start(script);
  await again.inOnePiece();
  await again.inOnePiece();
  again.done();

  const sentBack = start(script);
  const answer = contentOf(await sentBack.inOnePiece());
  await assert.rejects(
    sentBack.inOnePiece({ messages: [asked, claudeSaid(answer), asked] }),
    /messages\.1: .*schema_enforcement_failed is thrown away/,
  );
});

test("after another model took over, the thinking and calls of the first one stay out", async () => {
  const line = fallsBack([thinks(), says("Drie.")], {
    to: "claude-opus-5",
    before: [thinks(), says("Ik kijk."), calls("hours__list")],
  });
  const settings = { betas: FALLBACK, fallbacks: "default", tools: [hours] };
  const next = async (change: (answer: Block[]) => Block[]) => {
    const claude = start([line, says("Graag.")]);
    const answer = contentOf(await claude.streamed(settings));
    assert.deepEqual(answer.map((b) => b.type), ["thinking", "text", "tool_use", "fallback", "thinking", "text"]);
    await claude.streamed({ ...settings, messages: [asked, claudeSaid(change(answer)), user("Dank")] });
    claude.done();
  };
  await next((answer) => answer.filter((_, i) => i !== 0 && i !== 2));
  await assert.rejects(next((answer) => answer.filter((_, i) => i !== 2)), /messages\.1\.content\.0: this block stays out/);
  await assert.rejects(next((answer) => answer.slice(4)), /messages\.1\.content\.0: Claude gave text here/);
});

// ── Afterwards ─────────────────────────────────────────────────────────────

test("a test can read every request as it was sent", async () => {
  const claude = start([says("Een"), says("Twee")]);
  const messages = [user("Hoi")];
  const betas = ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"];
  await claude.inOnePiece({ messages, betas });
  messages.push(claudeSaid("Een"), user("En?"));
  await claude.streamed({ messages });
  assert.deepEqual(claude.requests.map((r) => r.body.messages.length), [1, 3]);
  assert.deepEqual(claude.requests.map((r) => r.body.stream ?? false), [false, true]);
  assert.deepEqual(claude.requests[0]!.betas, betas);
});

test("a request without a prepared answer fails, also when the app hides it", async () => {
  const claude = start([says("Een")]);
  await claude.inOnePiece();
  claude.done();
  const more = { messages: [asked, claudeSaid("Een"), asked] };
  await assert.rejects(claude.inOnePiece(more), /no answer was prepared/);
  assert.throws(claude.done, /request 2: script: no answer was prepared/);
});

test("an answer that nobody asked for fails", async () => {
  const claude = start([says("Een"), newConversation, says("Twee")]);
  await claude.inOnePiece();
  assert.throws(claude.done, /1 prepared answer\(s\) were never asked for/);
});

test("a prepared answer that does not fit the request fails", async () => {
  await assert.rejects(start([failsHalfway()]).inOnePiece(), /stream: this prepared error only exists in a streamed answer/);
  const other = fallsBack(says("Hoi"), { to: "claude-opus-5" });
  await assert.rejects(start([other]).inOnePiece(), /fallbacks: do not let claude-opus-5 take over/);
  await assert.rejects(
    start([other]).inOnePiece({ betas: FALLBACK, fallbacks: [{ model: "claude-opus-5-5" }] }),
    /fallbacks: do not let claude-opus-5 take over/,
  );
});

test("only the messages endpoint has answers", async () => {
  const { client, params, done } = start([]);
  const { model, messages } = params({});
  await assert.rejects(client.beta.messages.countTokens({ model, messages }), Anthropic.APIConnectionError);
  assert.throws(done, /POST \/v1\/messages\/count_tokens: only POST \/v1\/messages has answers here/);
});
