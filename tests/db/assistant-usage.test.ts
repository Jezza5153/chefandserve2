/** What the assistant uses: per call, in dollars, and together with what was counted before. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { and, eq } from "drizzle-orm";

import { aggregateUsage, checkAiBudget, getAiUsageSummary, recordAiUsage, type UsageBag } from "@/lib/ai/read-model/ai-usage";
import { db } from "@/lib/db/client";
import { businessSettings, notifications } from "@/lib/db/schema";

import { calls, fails, replies, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { assistantOn, openAiOn, send, settings } from "./_assistant";

useDatabase();

const now = new Date("2026-12-22T12:00:00Z");
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const tally = async () => {
  const [row] = await db.select().from(businessSettings).where(eq(businessSettings.key, "ai_usage"));
  return (row?.value as UsageBag | undefined)?.days ?? {};
};

test("a day from before, without an amount, adds up with what is counted now", async () => {
  await db.insert(businessSettings).values({
    key: "ai_usage",
    value: {
      days: {
        "2026-12-21": { "gpt-5.4": { prompt: 1_000_000, completion: 100_000, turns: 40 } },
        "2026-12-22": { "gpt-5.4": { prompt: 200_000, completion: 10_000, turns: 5 } },
      },
    },
  });
  await recordAiUsage({ model: "gpt-5.4", promptTokens: 100_000, cacheReadTokens: 80_000, completionTokens: 2_000, now });
  const sum = await getAiUsageSummary({ now });
  assert.deepEqual([sum.promptTokens, sum.completionTokens, sum.turns], [1_300_000, 112_000, 46]);
  // 2,50 + 1,50 op de 21e; 0,50 + 0,15 van vanochtend; nu 20.000 vers, 80.000 uit de cache, 2.000 antwoord.
  near(sum.cost.amount, 4 + 0.65 + (0.05 + 0.02 + 0.03));
  assert.equal(sum.cost.currency, "USD");
  near((await checkAiBudget(now)).spent, 0.75);
});

test("every call counts at its own price, one question is one question", async (t) => {
  assistantOn(t, [
    replies(calls("clients__find"), { input: 1_000, output: 100, cacheWrite1h: 10_000 }),
    replies(says("Er zijn geen klanten."), { input: 200, output: 50, cacheRead: 11_000 }),
  ]);
  await signIn({ role: "owner" });
  await send({ text: "Welke klanten zijn er?" });
  const [day] = Object.values(await tally());
  const { calls: made, turns, prompt, cacheRead, usd } = day!["claude-opus-5-6"]!;
  assert.deepEqual([made, turns, prompt, cacheRead], [2, 1, 22_200, 11_000]);
  // Per million: $4 in, $20 out, $8 written for an hour, $0.20 read from the cache.
  near(usd!, (1_200 * 4 + 150 * 20 + 10_000 * 8 + 11_000 * 0.2) / 1_000_000);
});

test("the calls to OpenAI count in the same way", async (t) => {
  openAiOn(t, [{ tools: [["clients.find", {}]] }, "Er zijn geen klanten."]);
  await signIn({ role: "owner" });
  await send({ text: "Welke klanten zijn er?" });
  const [day] = Object.values(await tally());
  assert.deepEqual([day!["gpt-5.4"]!.calls, day!["gpt-5.4"]!.turns, day!["gpt-5.4"]!.prompt], [2, 1, 200]);
});

test("a question that fails halfway is still counted", async (t) => {
  t.mock.method(console, "error", () => {});
  assistantOn(t, [replies(calls("clients__find"), { input: 100, output: 10 }), fails.badKey]);
  await signIn({ role: "owner" });
  assert.equal((await send({ text: "Welke klanten zijn er?" })).status, 502);
  assert.equal(aggregateUsage({ days: await tally() }, "2000-01-01").prompt, 100);
});

test("without a setting a day has a limit too", async (t) => {
  assert.equal((await checkAiBudget(now)).limit, 10);
  settings(t, { AI_DAILY_BUDGET: 25 });
  assert.equal((await checkAiBudget(now)).limit, 25);
  settings(t, { AI_DAILY_BUDGET_USD: "3.5" });
  assert.equal((await checkAiBudget(now)).limit, 3.5);
});

test("an answer from an unknown model counts at the highest price, and the office hears it once", async (t) => {
  t.mock.method(console, "error", () => {});
  const user = await signIn({ role: "owner" });
  const call = { model: "something-new", promptTokens: 1_000_000, completionTokens: 0, now };
  await recordAiUsage(call);
  await recordAiUsage(call);
  near((await checkAiBudget(now)).spent, 10);
  const told = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, user.id), eq(notifications.type, "ai_unknown_model")));
  assert.equal(told.length, 1);
  assert.match(told[0]!.body!, /something-new/);
});
