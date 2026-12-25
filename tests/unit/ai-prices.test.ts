/** What a call to a model costs, against amounts worked out by hand. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { callCostUsd, type Meters } from "@/lib/ai/prices";

const cost = (model: string, tokens: Partial<Meters>) =>
  callCostUsd(model, { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, ...tokens });
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("each of the five meters has its own price", () => {
  const call = { input: 10_000, output: 2_000, cacheRead: 50_000, cacheWrite5m: 8_000, cacheWrite1h: 4_000 };
  // 0,04 + 0,04 + 0,01 + 8.000 × $5 + 4.000 × $8 per miljoen
  near(cost("claude-opus-5-6", call).usd, 0.04 + 0.04 + 0.01 + 0.04 + 0.032);
  // De helft per token.
  near(cost("claude-sonnet-5-6", call).usd, 0.02 + 0.02 + 0.005 + 0.02 + 0.016);
});

test("a long prompt to the small model costs more from the first token on", () => {
  near(cost("claude-haiku-5-5", { input: 100_000, output: 1_000 }).usd, 0.01 + 0.0005);
  near(cost("claude-haiku-5-5", { input: 100_001, output: 1_000 }).usd, 0.0500005 + 0.0025);
  // What comes from the cache counts for the length of the prompt.
  near(cost("claude-haiku-5-5", { input: 10_000, cacheWrite5m: 91_000 }).usd, 0.005 + 0.056875);
});

test("an older model that answers in place of the asked one counts at its own price", () => {
  const call = { input: 100_000, output: 10_000, cacheRead: 1_000_000, cacheWrite1h: 10_000 };
  near(cost("claude-opus-5-5", call).usd, 0.4 + 0.2 + 0.2 + 0.08);
  for (const name of ["claude-opus-5", "claude-opus-4-8"]) near(cost(name, call).usd, 0.5 + 0.25 + 0.5 + 0.1);
  near(cost("claude-sonnet-5-5", call).usd, 0.2 + 0.1 + 0.1 + 0.04);
  near(cost("claude-sonnet-5", call).usd, 0.2 + 0.1 + 0.2 + 0.04);
});

test("the dated name in an answer has the price of the model", () => {
  for (const name of ["gpt-5.4", "gpt-5.4-2026-03-05"]) {
    assert.deepEqual(cost(name, { input: 1_000_000 }), { usd: 2.5, known: true });
  }
});

test("a model without a price counts at the highest one and says so", () => {
  const call = { input: 1_000_000, output: 1_000_000 };
  assert.deepEqual(cost("something-new", call), { usd: 30, known: false });
});
