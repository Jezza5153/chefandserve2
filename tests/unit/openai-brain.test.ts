/** OpenAI behind the same step as Claude: what it is sent, and what comes back. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { createOpenAiBrain, type OpenAiTransport } from "@/lib/ai/runtime/openai-brain";
import type { StepRequest, WireMessage } from "@/lib/ai/runtime/step";
import type { SupplierError } from "@/lib/ai/runtime/supplier-error";
import { claudeToolDefinitions } from "@/lib/ai/runtime/tool-definitions";
import { buildRegistry } from "@/lib/ai/tools";

type Reply = { status: number; json: unknown } | Error;
type Sent = { model: string; messages: Record<string, unknown>[]; tools?: { function: { name: string } }[]; tool_choice?: string };

/** The brain on top of prepared replies, one per call. */
function start(replies: Reply[], second: string | null = null) {
  const sent: Sent[] = [];
  const transport: OpenAiTransport = async ({ body }) => {
    sent.push(JSON.parse(body) as Sent);
    const reply = replies[sent.length - 1]!;
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const modelFor = (job: string) => (job === "fallback" ? second : "gpt-5.4");
  const brain = createOpenAiBrain({ key: "sk-test", modelFor, transport, retryDelaysMs: [0, 0] });
  const step = (more: Partial<StepRequest> = {}) =>
    brain.step({
      job: "office",
      frozen: { system: [{ type: "text", text: "Regels" }], tools: [], betas: [] },
      messages: [{ role: "user", content: [{ type: "text", text: "Dag" }] }],
      ...more,
    });
  return { sent, step };
}
const ok = (message: object, more: object = {}, finish_reason = "stop"): Reply => {
  return { status: 200, json: { model: "gpt-5.4-2026", choices: [{ message, finish_reason }], ...more } };
};
const failed = (status: number, code = "x") => ({ status, json: { error: { code, message: "no" } } });
const quiet = (t: TestContext) => t.mock.method(console, "warn", () => {});

test("a chat in blocks becomes the messages OpenAI knows, with every result behind its call", async () => {
  const messages: WireMessage[] = [
    { role: "user", content: [{ type: "text", text: "Door het systeem" }, { type: "text", text: "Wie werkt er?" }] },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Ik kijk." },
        { type: "tool_use", id: "a", name: "shifts__find", input: { day: "morgen" } },
        { type: "tool_use", id: "b", name: "chefs__find", input: {} },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "a", content: "Eén dienst" },
        { type: "tool_result", tool_use_id: "b", content: "Niet gelukt.", is_error: true },
        { type: "text", text: "En overmorgen?" },
      ],
    },
  ];
  const { sent, step } = start([ok({ content: "Twee chefs." })]);
  await step({ messages });
  const call = (id: string, name: string, args: string) => ({ id, type: "function", function: { name, arguments: args } });
  assert.deepEqual(sent[0]!.messages, [
    { role: "system", content: "Regels" },
    { role: "user", content: "Door het systeem\n\nWie werkt er?" },
    {
      role: "assistant",
      content: "Ik kijk.",
      tool_calls: [call("a", "shifts__find", '{"day":"morgen"}'), call("b", "chefs__find", "{}")],
    },
    { role: "tool", tool_call_id: "a", content: "Eén dienst" },
    { role: "tool", tool_call_id: "b", content: "Niet gelukt." },
    { role: "user", content: "En overmorgen?" },
  ]);
});

test("the answer comes back in blocks, with its reason to stop and its tokens", async () => {
  const usage = { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 80 }, completion_tokens: 10 };
  const tool_calls = [
    { id: "a", function: { name: "chefs__find", arguments: '{"query":"Lisa"}' } },
    { id: "b", function: { name: "chefs__find", arguments: "{half" } },
  ];
  const heard: string[] = [];
  const { step } = start([ok({ content: "Even kijken.", tool_calls }, { usage }), ok({ content: "Dag" }, {}, "length"), ok({ content: null })]);
  const answer = await step({ onText: (text) => void heard.push(text) });
  assert.deepEqual(answer, {
    model: "gpt-5.4-2026",
    content: [
      { type: "text", text: "Even kijken." },
      { type: "tool_use", id: "a", name: "chefs__find", input: { query: "Lisa" } },
      // Not an object, so the gate refuses it and says so.
      { type: "tool_use", id: "b", name: "chefs__find", input: "{half" },
    ],
    stopReason: "tool_use",
    requestId: null,
    usage: [{ model: "gpt-5.4-2026", tokens: { input: 20, output: 10, cacheRead: 80, cacheWrite5m: 0, cacheWrite1h: 0 } }],
  });
  assert.deepEqual(heard, ["Even kijken."]);
  assert.equal((await step()).stopReason, "max_tokens");
  assert.deepEqual((await step()).content, []);
});

test("it gets every tool, and in the last step it may not call one", async () => {
  const tools = claudeToolDefinitions(buildRegistry().list());
  const frozen = { system: [], tools, betas: [] };
  const { sent, step } = start([ok({ content: "Dag" }), ok({ content: "Dag" })]);
  await step({ frozen });
  await step({ frozen, last: true });
  assert.deepEqual(sent[0]!.tools!.map((tool) => tool.function.name), tools.map((tool) => tool.name));
  assert.deepEqual(sent.map((s) => s.tool_choice), ["auto", "none"]);
});

test("busy is tried again, then the second model gets one go", async (t) => {
  quiet(t);
  const { sent, step } = start([failed(500), new Error("lost"), failed(429), ok({ content: "Dag" })], "gpt-4.1-mini");
  assert.equal((await step()).content[0]!.text, "Dag");
  assert.deepEqual(sent.map((s) => s.model), ["gpt-5.4", "gpt-5.4", "gpt-5.4", "gpt-4.1-mini"]);
});

for (const [status, code, kind] of [
  [429, "insufficient_quota", "no_credit"],
  [402, "", "no_credit"],
  [401, "", "bad_key"],
  [400, "", "refused"],
] as const) {
  test(`status ${status} ${code} is ${kind}, and is not tried again`, async () => {
    const { sent, step } = start([failed(status, code)]);
    await assert.rejects(step(), (err: SupplierError) => err.kind === kind);
    assert.equal(sent.length, 1);
  });
}

test("somebody who stops the question ends it, without another try", async () => {
  const stop = new AbortController();
  const { sent, step } = start([failed(500), failed(500)], "gpt-4.1-mini");
  const asked = step({ signal: stop.signal });
  stop.abort(new Error("gestopt"));
  await assert.rejects(asked, /gestopt/);
  assert.equal(sent.length, 1);
});
