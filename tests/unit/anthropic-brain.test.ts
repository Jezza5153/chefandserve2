/**
 * One step of a conversation with Claude, through the stand-in: what is sent, what comes back, and
 * what the person notices when something goes wrong. Waiting costs no time here, the clock is ours.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { AiJob } from "@/lib/ai/config";
import type { Meters } from "@/lib/ai/prices";
import { askJson, createAnthropicBrain } from "@/lib/ai/runtime/anthropic-brain";
import type { Block, Frozen, StepAnswer, StepRequest, WireMessage } from "@/lib/ai/runtime/step";
import { SUPPLIER_ERROR_TEXT, SupplierError, type SupplierErrorKind } from "@/lib/ai/runtime/supplier-error";
import {
  breaksOff,
  calls,
  fails,
  failsHalfway,
  failsSchema,
  fakeClaude,
  fallsBack,
  fallsSilent,
  pauses,
  refuses,
  replies,
  runsOutOfContext,
  runsOutOfTokens,
  says,
  staysWith,
  thinks,
  type Answer,
  type Step,
} from "../../scripts/lib/fake-claude";

const OPUS = "claude-opus-5-6";
const SONNET = "claude-sonnet-5-6";
const HAIKU = "claude-haiku-5-5";
type Models = Record<AiJob, string | null>;
const MODELS: Models = { office: OPUS, fallback: SONNET, portal: HAIKU, cv: HAIKU };

const HOUR = { type: "ephemeral", ttl: "1h" };

const tool = (name: string) => {
  const input_schema = { type: "object", properties: {}, additionalProperties: false };
  return { name, description: name, input_schema, strict: true as const };
};
const frozen: Frozen = {
  system: [
    { type: "text", text: "Je helpt een uitzendbureau.\n" },
    { type: "text", text: "Vandaag is het 3 maart 2030." },
  ],
  tools: [tool("hours__approve"), tool("hours__list")],
  betas: [],
};
const user = (...content: Block[]): WireMessage => ({ role: "user", content });
const question = user(says("Hoeveel uren staan er open?"));

type Fetch = typeof globalThis.fetch;

/** Lets every wait pass at once. `seconds()` tells how much time went by for the code. */
function ourClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  // The mocked clock does not reach this one by itself.
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("too late", "TimeoutError")), ms);
    return controller.signal;
  });
  return {
    seconds: () => Date.now() / 1000,
    async pass<T>(work: Promise<T>): Promise<T> {
      let busy = true;
      const done = () => void (busy = false);
      work.then(done, done);
      while (busy) {
        for (let i = 0; i < 10; i++) await new Promise(setImmediate);
        if (busy) t.mock.timers.tick(500);
      }
      return work;
    },
  };
}

const event = (type: string, more = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const opening = event("message_start", {
  message: { role: "assistant", model: OPUS, content: [], usage: { input_tokens: 10, output_tokens: 1 } },
});
const blockStart = (content_block: Block) => event("content_block_start", { index: 0, content_block });
const delta = (type: string, piece: object) => event("content_block_delta", { index: 0, delta: { type, ...piece } });
const eventStream = { "content-type": "text/event-stream", "request-id": "req_raw" };
/** Exactly these events and then the end, for what the stand-in does not play. */
const plays = (...events: string[]): Fetch => async () => new Response(events.join(""), { headers: eventStream });
const neverAnswers: Fetch = (_url, init) =>
  new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));

/** Asks one step and gives what the person has on the screen, next to the answer or the error. */
async function step(
  t: TestContext,
  script: Array<Step | Fetch>,
  asked: Partial<StepRequest> = {},
  models: Partial<Models> = {},
) {
  const claude = fakeClaude(script.filter((line) => typeof line !== "function"));
  const clock = ourClock(t);
  const log: string[] = [];
  t.mock.method(console, "warn", (line: string) => void log.push(line));
  const sentAt: number[] = [];
  const askedOf: string[] = [];
  const fetch: Fetch = (url, init) => {
    const line = script[sentAt.length];
    sentAt.push(clock.seconds());
    askedOf.push(JSON.parse(String(init?.body)).model);
    return (typeof line === "function" ? line : claude.fetch)(url, init);
  };
  const brain = createAnthropicBrain({ key: "test-key", modelFor: (job) => ({ ...MODELS, ...models })[job], fetch });
  const screen = { text: "", resets: 0 };
  const lost: StepAnswer["usage"] = [];
  const request: StepRequest = {
    job: "office",
    frozen,
    messages: [question],
    onText: (delta) => void (screen.text += delta),
    onReset: () => {
      screen.text = "";
      screen.resets++;
    },
    onLost: (usage) => void lost.push(...usage),
    ...asked,
  };
  let answer: StepAnswer | undefined;
  let error: unknown;
  await clock.pass(brain.step(request)).then(
    (value) => (answer = value),
    (err: unknown) => (error = err),
  );
  claude.done();
  return { answer: answer!, error, screen, lost, log, sentAt, askedOf, requests: claude.requests };
}

const kindOf = (error: unknown) => (error instanceof SupplierError ? error.kind : error);
const tokens = (some: Partial<Meters>): Meters => {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, ...some };
};

// ── What goes out ──────────────────────────────────────────────────────────

test("the office gets the strong model, and an older one can take over a declined question", async (t) => {
  const { requests } = await step(t, [says("Drie.")]);
  const { body } = requests[0]!;
  assert.deepEqual(body, {
    model: OPUS,
    max_tokens: 16_000,
    stream: true,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    tool_choice: { type: "auto" },
    cache_control: HOUR,
    fallbacks: "default",
    // The next test looks at these two.
    system: body.system,
    tools: body.tools,
    messages: [question],
  });
});

test("the portal gets the light model with less effort, and nothing takes over from it", async (t) => {
  const { requests } = await step(t, [says("Drie.")], { job: "portal" });
  const { body } = requests[0]!;
  assert.equal(body.model, HAIKU);
  assert.deepEqual(body.output_config, { effort: "low" });
  assert.equal(body.fallbacks, undefined);
});

test("the fixed part goes out as it was given, with one mark for the cache at its end", async (t) => {
  const before = JSON.stringify(frozen);
  const { requests } = await step(t, [says("Drie.")]);
  const { system, tools } = requests[0]!.body;
  const [first, second] = frozen.system;
  assert.equal(
    JSON.stringify(system),
    JSON.stringify([first, { ...second, cache_control: HOUR }]),
  );
  assert.equal(JSON.stringify(tools), JSON.stringify(frozen.tools));
  assert.equal(JSON.stringify(frozen), before);
});

test("the last step keeps its tools and may not use them", async (t) => {
  const { requests } = await step(t, [says("Drie.")], { last: true });
  assert.deepEqual(requests[0]!.body.tool_choice, { type: "none" });
  assert.equal(requests[0]!.body.tools?.length, 2);
});

test("a conversation without tools or instructions can be asked too", async (t) => {
  const { answer } = await step(t, [says("Hallo.")], { frozen: { system: [], tools: [], betas: [] } });
  assert.equal(answer.stopReason, "end_turn");
});

test("the names of extra features go along once", async (t) => {
  const betas = ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"];
  const { requests } = await step(t, [says("Drie.")], { frozen: { ...frozen, betas } });
  assert.deepEqual(requests[0]!.betas.toSorted(), betas);
});

// ── What comes back ────────────────────────────────────────────────────────

test("an answer comes back exactly as Claude wrote it, and Claude accepts it again", async (t) => {
  const said = [thinks("even kijken"), says("Ik kijk even."), calls("hours__list", { week: 12 }, "toolu_7")];
  const claude = fakeClaude([said, says("Er staan drie uren open.")]);
  const brain = createAnthropicBrain({ key: "test-key", modelFor: (job) => MODELS[job], fetch: claude.fetch });
  let seen = "";
  const first = await brain.step({ job: "office", frozen, messages: [question], onText: (delta) => (seen += delta) });
  assert.deepEqual(first, {
    model: OPUS,
    content: [{ ...said[0], signature: "signature_1" }, said[1], said[2]],
    stopReason: "tool_use",
    requestId: "req_1",
    usage: [{ model: OPUS, tokens: tokens({ input: 10, output: 5 }) }],
  });
  assert.equal(seen, "Ik kijk even.");

  const found = user({ type: "tool_result", tool_use_id: "toolu_7", content: "3 uren open" });
  const messages = [question, { role: "assistant" as const, content: first.content }, found];
  const second = await brain.step({ job: "office", frozen, messages });
  assert.deepEqual(second.content, [says("Er staan drie uren open.")]);
  claude.done();
});

const text = says("Een stukje tekst.");
const STOPS: Array<[StepAnswer["stopReason"], Step]> = [
  ["end_turn", text],
  ["stop_sequence", { ...replies(text), stop: "stop_sequence" }],
  ["tool_use", calls("hours__list")],
  ["pause_turn", pauses(text)],
  ["max_tokens", runsOutOfTokens([text, calls("hours__list", { week: 12 })])],
  ["model_context_window_exceeded", runsOutOfContext(text)],
  ["refusal", refuses("cyber", text)],
  ["schema_enforcement_failed", failsSchema([text, calls("hours__list", { week: 12 })])],
];
for (const [stopReason, line] of STOPS) {
  test(`an answer that stops with ${stopReason} is an answer, not an error`, async (t) => {
    const { answer, requests, screen } = await step(t, [line]);
    assert.equal(answer.stopReason, stopReason);
    assert.equal(requests.length, 1);
    assert.equal(screen.resets, 0);
  });
}

test("why Claude declined is in the log, what was asked is not", async (t) => {
  const { log } = await step(t, [refuses("bio")]);
  assert.equal(log.length, 1);
  assert.match(log[0]!, /bio.*req_1/);
  assert.doesNotMatch(log[0]!, /uren/);
});

// ── What it cost ───────────────────────────────────────────────────────────

test("an ordinary answer counts on all five meters", async (t) => {
  const usage = { input: 40, output: 30, cacheRead: 5_000, cacheWrite5m: 200, cacheWrite1h: 700 };
  const { answer, lost } = await step(t, [replies(says("Drie."), usage)]);
  assert.deepEqual(answer.usage, [{ model: OPUS, tokens: usage }]);
  assert.deepEqual(lost, []);
});

test("when an older model takes over halfway, both count for what they did", async (t) => {
  const handover = fallsBack(says("Drie uren."), {
    to: "claude-opus-4-8",
    before: says("Ik kijk"),
    declined: { input: 100, output: 8, cacheRead: 900 },
    usage: { input: 1_000, output: 20, cacheWrite1h: 60 },
  });
  const { answer, screen } = await step(t, [handover]);
  assert.equal(answer.model, "claude-opus-4-8");
  assert.deepEqual(answer.usage, [
    { model: OPUS, tokens: tokens({ input: 100, output: 8, cacheRead: 900 }) },
    { model: "claude-opus-4-8", tokens: tokens({ input: 1_000, output: 20, cacheWrite1h: 60 }) },
  ]);
  assert.deepEqual(answer.content.map((block) => block.type), ["text", "fallback", "text"]);
  assert.equal(screen.text, "Ik kijkDrie uren.");
});

test("when the older model answers from the start, only that one counts", async (t) => {
  const { answer } = await step(t, [staysWith("claude-opus-5-5", says("Drie."), { input: 300, output: 9 })]);
  assert.equal(answer.model, "claude-opus-5-5");
  assert.deepEqual(answer.usage, [{ model: "claude-opus-5-5", tokens: tokens({ input: 300, output: 9 }) }]);
});

test("a conversation that was handed over once goes on in the portal", async (t) => {
  const handover: Block = { type: "fallback", from: { model: SONNET }, to: { model: "claude-sonnet-5" } };
  const messages = [question, { role: "assistant" as const, content: [handover, says("Drie.")] }, user(says("En nu?"))];
  const { answer } = await step(t, [says("Vier.")], { job: "portal", messages });
  assert.equal(answer.model, HAIKU);
});

// ── Errors that do not pass by waiting ─────────────────────────────────────

const badRequest = (message: string): Answer => ({ ...fails.usageLimit, message });
const FINAL: Array<[string, SupplierErrorKind, Step]> = [
  ["our own monthly limit", "over_budget", fails.usageLimit],
  [
    "the monthly limit of the workspace",
    "over_budget",
    badRequest("You have reached your specified workspace API usage limits. You will regain access on 2030-01-01."),
  ],
  ["the monthly limit of the account", "over_budget", fails.spendLimit],
  ["a changed conversation", "other_conversation", fails.otherConversation],
  [
    "a changed last answer",
    "other_conversation",
    badRequest(
      "messages.1: `thinking` or `redacted_thinking` blocks in the latest assistant message cannot be modified.",
    ),
  ],
  ["another mistake in the request", "bad_request", badRequest("max_tokens: must be at least 1")],
  ["a model that does not exist", "bad_request", { ...fails.server, status: 404, type: "not_found_error" }],
  ["a request that is too large", "bad_request", { ...fails.server, status: 413, type: "request_too_large" }],
  ["a wrong key", "bad_key", fails.badKey],
  ["a key without the right", "bad_key", fails.forbidden],
  ["no credit", "no_credit", fails.noCredit],
  [
    "no credit, told as a mistake in the request",
    "no_credit",
    badRequest("Your credit balance is too low to access the Anthropic API."),
  ],
];
for (const [name, kind, line] of FINAL) {
  test(`${name}: one try, no second model, and the log can find the request`, async (t) => {
    const { error, askedOf } = await step(t, [line]);
    assert.equal(kindOf(error), kind);
    assert.deepEqual(askedOf, [OPUS]);
    assert.match((error as Error).message, /req_1/);
  });
}

test("no text for the person names a supplier", () => {
  for (const line of Object.values(SUPPLIER_ERROR_TEXT)) assert.doesNotMatch(line, /claude|anthropic|openai/i);
});

// ── Busy, before the answer starts ─────────────────────────────────────────

const BUSY: Array<[string, Step]> = [
  ["too many requests", fails.tooManyRequests()],
  ["a fault at the supplier", fails.server],
  ["a timeout at the supplier", fails.timeout],
  ["an overloaded supplier", fails.overloaded],
  ["no connection", fails.connection],
  ["a type of error that is new", { ...fails.server, status: 503, type: "brand_new_error" }],
];
for (const [name, line] of BUSY) {
  test(`${name}: the same model answers at the third try, within 20 seconds`, async (t) => {
    const { answer, askedOf, sentAt, screen } = await step(t, [line, line, says("Drie.")]);
    assert.deepEqual(answer.content, [says("Drie.")]);
    assert.deepEqual(askedOf, [OPUS, OPUS, OPUS]);
    assert.ok(sentAt[2]! - sentAt[0]! < 20);
    assert.deepEqual(screen, { text: "Drie.", resets: 0 });
  });
}

test("after three tries the second model does this step", async (t) => {
  const { answer, askedOf } = await step(t, [fails.overloaded, fails.overloaded, fails.overloaded, says("Drie.")]);
  assert.deepEqual(askedOf, [OPUS, OPUS, OPUS, SONNET]);
  assert.equal(answer.model, SONNET);
});

for (const [name, fallback] of [["no second model", null], ["the same model twice", OPUS]] as const) {
  test(`${name}: after three tries the person hears that it is busy`, async (t) => {
    const { error, askedOf } = await step(t, [fails.server, fails.server, fails.server], {}, { fallback });
    assert.equal(kindOf(error), "busy");
    assert.equal(askedOf.length, 3);
  });
}

test("the second model gets one try", async (t) => {
  const busy = fails.overloaded;
  const { error, askedOf } = await step(t, [busy, busy, busy, busy]);
  assert.equal(kindOf(error), "busy");
  assert.deepEqual(askedOf, [OPUS, OPUS, OPUS, SONNET]);
});

test("a wait that the supplier asks for is kept when it fits in 20 seconds", async (t) => {
  const { askedOf, sentAt } = await step(t, [fails.tooManyRequests(12), fails.tooManyRequests(12), says("Drie.")]);
  assert.deepEqual(askedOf, [OPUS, OPUS, SONNET]);
  assert.ok(sentAt[1]! - sentAt[0]! >= 12);
  // Another 12 seconds would be too long, so the second model starts at once.
  assert.ok(sentAt[2]! - sentAt[1]! < 1);
});

test("a wait that does not fit goes to the second model at once", async (t) => {
  const { askedOf, sentAt } = await step(t, [fails.tooManyRequests(60), says("Drie.")]);
  assert.deepEqual(askedOf, [OPUS, SONNET]);
  assert.ok(sentAt[1]! - sentAt[0]! < 1);
});

test("a supplier that never answers costs two minutes, not the whole function", async (t) => {
  const { error, askedOf, sentAt } = await step(t, [neverAnswers, neverAnswers]);
  assert.equal(kindOf(error), "busy");
  assert.deepEqual(askedOf, [OPUS, SONNET]);
  assert.ok(sentAt[1]! - sentAt[0]! <= 61);
});

test("the same model is left alone when the supplier says that trying again has no use", async (t) => {
  const { askedOf } = await step(t, [{ ...fails.server, headers: { "x-should-retry": "false" } }, says("Drie.")]);
  assert.deepEqual(askedOf, [OPUS, SONNET]);
});

// ── Trouble halfway an answer ──────────────────────────────────────────────

const HALFWAY: Array<[string, Step | Fetch]> = [
  ["an error in the stream", failsHalfway(says("Er staan nog"))],
  ["a lost connection", breaksOff(says("Er staan nog"))],
  ["a stream that falls silent", fallsSilent(says("Er staan nog"))],
  ["a stream that ends too early", plays(opening, blockStart(says("")), delta("text_delta", { text: "Er staan" }))],
];
for (const [name, line] of HALFWAY) {
  test(`${name}: the half answer goes off the screen and the second model does the step`, async (t) => {
    const { answer, askedOf, screen, lost } = await step(t, [line, says("Drie.")]);
    assert.deepEqual(askedOf, [OPUS, SONNET]);
    assert.deepEqual(answer.content, [says("Drie.")]);
    assert.deepEqual(screen, { text: "Drie.", resets: 1 });
    // The half answer costs money as well, and counts once.
    assert.deepEqual(lost.map(({ model, tokens }) => [model, tokens.input]), [[OPUS, 10]]);
    assert.deepEqual(answer.usage.map((line) => line.model), [SONNET]);
  });
}

test("when the second model breaks off too, nothing is left on the screen", async (t) => {
  const { error, askedOf, screen, lost } = await step(t, [breaksOff(says("Er staan")), breaksOff(says("Er zijn"))]);
  assert.equal(kindOf(error), "busy");
  assert.deepEqual(askedOf, [OPUS, SONNET]);
  assert.equal(screen.text, "");
  assert.deepEqual(lost.map((line) => line.model), [OPUS, SONNET]);
});

test("what Claude was filling in stays out of the log when it cannot be read", async (t) => {
  const call = blockStart(calls("hours__list", {}, "toolu_1"));
  const garbled = delta("input_json_delta", { partial_json: '{"chef": Testpersoon' });
  const line = plays(opening, call, garbled, event("content_block_stop", { index: 0 }));
  const { error, log } = await step(t, [line, line]);
  assert.equal(kindOf(error), "busy");
  for (const written of [...log, (error as Error).message]) {
    assert.match(written, /req_raw/);
    assert.doesNotMatch(written, /Testpersoon/);
  }
});

test("a mistake of our own while the answer is shown is not blamed on the supplier", async (t) => {
  const mistake = new TypeError("The stream to the browser is closed.");
  const onText = () => {
    throw mistake;
  };
  const { error, askedOf, lost } = await step(t, [says("Er staan nog drie uren open.")], { onText });
  assert.equal(error, mistake);
  assert.deepEqual(askedOf, [OPUS]);
  assert.equal(lost.length, 1);
});

test("30 seconds of silence are not a reason to give up, minutes of trickling are", async (t) => {
  const clock = ourClock(t);
  let asked = 0;
  /** Starts to answer, and after that only shows every 30 seconds that it is still there. */
  const fetch: Fetch = async (_url, init) => {
    asked++;
    const signal = init!.signal!;
    const bytes = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        const ping = () => {
          if (signal.aborted) return;
          controller.enqueue(bytes.encode(event("ping")));
          setTimeout(ping, 30_000);
        };
        signal.addEventListener("abort", () => controller.error(signal.reason));
        controller.enqueue(bytes.encode(opening));
        ping();
      },
    });
    return new Response(body, { headers: eventStream });
  };
  const brain = createAnthropicBrain({ key: "test-key", modelFor: (job) => MODELS[job], fetch });
  const began = clock.seconds();
  await assert.rejects(clock.pass(brain.step({ job: "office", frozen, messages: [question] })), { kind: "busy" });
  const lasted = clock.seconds() - began;
  assert.ok(lasted > 120 && lasted < 270, `${lasted} seconds`);
  assert.equal(asked, 1);
});

// ── The person stops ───────────────────────────────────────────────────────

const STOPPED: Array<[string, Step[], (stop: () => void) => Partial<StepRequest>, number, string[]]> = [
  ["before the question is sent", [], (stop) => (stop(), {}), 0, []],
  ["halfway the answer", [says("Er staan nog drie uren open.")], (stop) => ({ onText: stop }), 1, [OPUS]],
  ["while it waits for the next try", [fails.tooManyRequests(12)], (stop) => (setTimeout(stop, 500), {}), 1, []],
];
for (const [name, script, asked, sent, paid] of STOPPED) {
  test(`stopping ${name} ends the step at once, and is no error of the supplier`, async (t) => {
    const claude = fakeClaude(script);
    const clock = ourClock(t);
    const began = clock.seconds();
    const controller = new AbortController();
    const reason = new DOMException("The browser left.", "AbortError");
    const brain = createAnthropicBrain({ key: "test-key", modelFor: (job) => MODELS[job], fetch: claude.fetch });
    const lost: string[] = [];
    const onLost: StepRequest["onLost"] = (usage) => void lost.push(...usage.map((line) => line.model));
    const request = { job: "office" as const, frozen, messages: [question], signal: controller.signal, onLost };
    const work = brain.step({ ...request, ...asked(() => controller.abort(reason)) });
    await assert.rejects(clock.pass(work), (err) => err === reason);
    assert.ok(clock.seconds() - began <= 1);
    assert.equal(claude.requests.length, sent);
    assert.deepEqual(lost, paid);
    claude.done();
  });
}

// ── One answer in JSON ─────────────────────────────────────────────────────

const schema = {
  type: "object",
  properties: { facts: { type: "array", items: { type: "string" } } },
  required: ["facts"],
  additionalProperties: false,
};
async function json(t: TestContext, script: Step[]) {
  const claude = fakeClaude(script);
  const clock = ourClock(t);
  t.mock.method(console, "warn", () => {});
  const options = { key: "test-key", modelFor: (job: AiJob) => MODELS[job], fetch: claude.fetch };
  const lost: string[] = [];
  const onLost: StepRequest["onLost"] = (usage) => void lost.push(...usage.map((line) => line.model));
  const asked = { job: "cv" as const, system: "Haal de feiten eruit.", question: "Kookt al tien jaar.", schema };
  const work = askJson(options, { ...asked, onLost });
  try {
    return { answer: await clock.pass(work), requests: claude.requests, lost };
  } finally {
    claude.done();
  }
}

test("a background job gets its answer as data, from the light model", async (t) => {
  const { answer, requests } = await json(t, [[thinks(), says('{"facts":["Tien jaar ervaring"]}')]]);
  assert.deepEqual(answer, {
    ok: true,
    value: { facts: ["Tien jaar ervaring"] },
    requestId: "req_1",
    usage: [{ model: HAIKU, tokens: tokens({ input: 10, output: 5 }) }],
  });
  const { model, output_config } = requests[0]!.body;
  assert.equal(model, HAIKU);
  assert.deepEqual(output_config, { effort: "low", format: { type: "json_schema", schema } });
});

const NO_DATA: Array<[string, "refused" | "cut_off" | "wrong_shape", Step]> = [
  ["Claude declines", "refused", refuses("bio")],
  ["the answer is too long", "cut_off", runsOutOfTokens(says('{"facts":["Tien'))],
  ["the text does not fit", "cut_off", runsOutOfContext(says('{"facts":'))],
  ["the answer never gets the shape", "wrong_shape", failsSchema(says('{"facts":[]}'))],
  ["the answer is not JSON", "wrong_shape", says("Dat weet ik niet.")],
  ["the answer is empty", "wrong_shape", thinks()],
];
for (const [name, reason, line] of NO_DATA) {
  test(`${name}: the background job hears "${reason}", and what it cost`, async (t) => {
    const { answer } = await json(t, [line]);
    assert.ok(!answer.ok);
    assert.equal(answer.reason, reason);
    assert.equal(answer.usage.length, 1);
  });
}

test("when an older model takes over halfway, only what that one wrote is the data", async (t) => {
  const handover = fallsBack(says('{"facts":[]}'), { to: "claude-sonnet-5", before: says('{"facts":["Ti') });
  const { answer } = await json(t, [breaksOff(says("{")), handover]);
  assert.deepEqual(answer.ok && answer.value, { facts: [] });
});

test("a background job that breaks off halfway goes to the second model, and both count", async (t) => {
  const { answer, lost } = await json(t, [breaksOff(says('{"facts":')), says('{"facts":[]}')]);
  assert.deepEqual(lost, [HAIKU]);
  assert.deepEqual(answer.usage.map((line) => line.model), [SONNET]);
});

test("without credit the background job stops with that reason", async (t) => {
  await assert.rejects(json(t, [fails.noCredit]), { name: "SupplierError", kind: "no_credit" });
});
