/** What the health page says about the assistant. */
import "./_ops-settings";

import assert from "node:assert/strict";
import { test } from "node:test";

import { aiReady } from "@/lib/ai/read-model/assistant-ready";
import { askForJson } from "@/lib/ai/runtime/provider";
import { clearSupplierBlock, rememberSupplierBlock, supplierBlock } from "@/lib/ai/supplier-block";
import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { getSystemHealth } from "@/lib/integrations/health-report";

import { fails } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { assistantOn, settings } from "./_assistant";

useDatabase();

const assistant = async (at?: string) => (await getSystemHealth(at ? Date.parse(at) : undefined)).find((p) => p.key === "assistant")!;

test("the health page tells what is wrong with the assistant and what to do, without a supplier", async (t) => {
  settings(t, { AI_ENABLED: "false" });
  assert.deepEqual([(await assistant()).state, (await assistant()).alarm], ["off", false]);
  assistantOn(t, [], { ANTHROPIC_API_KEY: undefined });
  const noKey = await assistant();
  assert.deepEqual([noKey.state, noKey.alarm], ["broken", true]);
  assert.match(noKey.detail, /geen sleutel/);

  settings(t, { ANTHROPIC_API_KEY: "sk-ant-test" });
  assert.equal((await assistant()).state, "never");
  await rememberSupplierBlock("no_credit");
  const empty = await assistant();
  assert.deepEqual([empty.state, empty.alarm], ["broken", true]);
  assert.match(`${empty.detail} ${empty.todo}`, /tegoed.*op\. Vul het tegoed aan.*Probeer opnieuw/);
  assert.doesNotMatch(JSON.stringify([noKey, empty]), /openai|anthropic|claude/i);
});

test("our own monthly limit: the office and the health page say what to do and when it passes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-12-22T12:00:00Z") });
  assistantOn(t);
  const { id: userId } = await signIn({ role: "owner" });
  await rememberSupplierBlock("over_budget");
  const state = await assistant();
  assert.deepEqual([state.state, state.alarm], ["broken", true]);
  assert.match(`${state.detail} ${state.todo}`, /maandbudget.*op\. Verhoog de limiet.*Probeer opnieuw.*weer vanaf 1 januari\./);

  await rememberSupplierBlock("over_budget");
  const told = await db.select().from(notifications);
  assert.deepEqual(told.map((n) => [n.userId, n.title]), [[userId, "Het maandbudget van de assistent is op"]]);
  assert.match(told[0]!.body!, /Verhoog de limiet.*nieuwe maand/);
  assert.doesNotMatch(JSON.stringify([state.detail, state.todo, told.map((n) => [n.title, n.body])]), /openai|anthropic|claude|over_budget/i);
  assert.equal((await assistant("2028-01-01T00:00:00Z")).state, "never", "in the new month it is over");
});

const QUESTION = {
  job: "cv",
  systemPrompt: "Lees de tekst.",
  question: "Een tekst.",
  schema: { name: "answer", strict: true, schema: { type: "object", properties: {}, required: [], additionalProperties: false } },
} as const;

test("after our own monthly limit is reached the assistant stops, and the office reads why", async (t) => {
  await signIn({ role: "owner" });
  const claude = assistantOn(t, [fails.usageLimit]);
  await assert.rejects(askForJson(QUESTION));
  assert.equal(claude.requests.length, 1);
  const state = await aiReady();
  assert.ok(!state.ready);
  assert.equal(state.reason, "blocked");
  assert.match(state.detail, /maandbudget van de assistent op\. Verhoog de limiet.*nieuwe maand/);
});

test("each reason why the assistant stops is told, also two on one day, and the same one only once", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  for (const reason of ["no_credit", "over_budget", "over_budget"] as const) {
    await rememberSupplierBlock(reason);
    await clearSupplierBlock();
  }
  const told = (await db.select().from(notifications)).map((n) => n.body!);
  assert.equal(told.length, 2);
  assert.match(told.join(" "), /tegoed.*nieuwe maand/);
});

test("the monthly limit passes with the month of the supplier, and can be reached again", async (t) => {
  assistantOn(t);
  const last = new Date("2027-12-31T22:30:00Z");
  const reason = async (at: string) => (await supplierBlock(new Date(at)))?.reason;
  await rememberSupplierBlock("over_budget", last);
  // Half past midnight here, and still December for the supplier.
  assert.equal(await reason("2027-12-31T23:30:00Z"), "over_budget");
  assert.equal(await reason("2028-01-01T00:00:00Z"), undefined);

  await rememberSupplierBlock("over_budget", new Date("2028-01-20T12:00:00Z"));
  assert.equal(await reason("2028-01-31T23:59:00Z"), "over_budget");
  assert.equal(await reason("2028-02-01T00:00:00Z"), undefined);

  await rememberSupplierBlock("over_budget", new Date("2028-02-20T12:00:00Z"));
  settings(t, { ANTHROPIC_API_KEY: "sk-ant-other" });
  assert.equal(await reason("2028-02-20T12:01:00Z"), undefined, "another key is another account");
});

test("used up credit does not pass with the month", async (t) => {
  assistantOn(t);
  await rememberSupplierBlock("no_credit", new Date("2027-12-22T12:00:00Z"));
  assert.equal((await supplierBlock(new Date("2028-03-01T12:00:00Z")))?.reason, "no_credit");
});
