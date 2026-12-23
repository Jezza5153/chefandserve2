/** Work the assistant does by itself at night, and the thumbs under its answers. */
import { cronRequest } from "./_ops-settings";
import "./_cv";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { GET as memoryMining } from "@/app/api/cron/ai-memory-mining/route";
import { GET as cvProfiling } from "@/app/api/cron/cv-profiling/route";
import { POST as giveFeedback } from "@/app/api/ai/feedback/route";
import type { Audience } from "@/lib/ai/config";
import { checkAiBudget } from "@/lib/ai/read-model/ai-usage";
import type { Block } from "@/lib/ai/runtime/step";
import { appendAnswer, appendResults, ask, finishAction, releaseTurn, startTurn } from "@/lib/ai/runtime/store";
import { db } from "@/lib/db/client";
import {
  aiFeedback, aiMemoryProposals, aiThreadMessages, chefDocuments, notifications, roles, userRoles, users,
} from "@/lib/db/schema";

import { fails, newConversation, refuses, replies, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeUser, signIn } from "../_support/factories";
import { assistantOn, settings } from "./_assistant";

useDatabase();

function jobsOn(t: TestContext) {
  const flags = ["AI_MEMORY_MINING_ENABLED", "CV_AI_PROFILING_ENABLED"];
  for (const flag of flags) process.env[flag] = "true";
  t.after(() => flags.forEach((flag) => delete process.env[flag]));
}
const read = async (res: Response): Promise<Record<string, unknown>> => ({ status: res.status, ...(await res.json()) });

/** One question in the chat of this person, stored the way the chat stores it. */
async function types(userId: string, text: string, { surface = "owner", rules = "" }: { surface?: Audience; rules?: string } = {}) {
  const frozen = { system: [{ type: "text", text: rules }], tools: [], betas: [] };
  const turn = (await startTurn({ userId, surface }, { provider: "anthropic", frozen }))!;
  await ask(turn, { about: "Regel van het systeem.", text });
  return turn;
}
async function colleague(key = "owner") {
  const user = await makeUser({ status: "active" });
  await db.insert(roles).values({ key, label: key }).onConflictDoNothing();
  const [role] = await db.select().from(roles).where(eq(roles.key, key));
  await db.insert(userRoles).values({ userId: user.id, roleId: role!.id });
  return user;
}
async function chat(text = "Onthoud: hotel Zon wil altijd twee koks.", surface: Audience = "owner", role = "owner") {
  const user = await colleague(role);
  await releaseTurn(await types(user.id, text, { surface }));
  return user;
}
async function chefWithCv(file = "cv.pdf") {
  const user = await makeUser({ kind: "chef" });
  const chef = await makeChef({ userId: user.id });
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "cv", filename: file, r2Key: `${chef.id}/${file}`, uploadedBy: user.id });
}

test("facts from the owner's chats are proposed, and the call counts for the day", async (t) => {
  jobsOn(t);
  const owner = await chat();
  await chat("Ik wil graag ochtenddiensten.", "chef");
  const found = says(JSON.stringify({ facts: ["Hotel Zon wil altijd twee koks"] }));
  const claude = assistantOn(t, [replies(found, { input: 100, output: 10 })]);
  assert.equal((await read(await memoryMining(cronRequest()))).proposed, 1);
  assert.equal(claude.requests.length, 1);
  assert.deepEqual((await db.select().from(aiMemoryProposals)).map((p) => [p.userId, p.fact]), [[owner.id, "Hotel Zon wil altijd twee koks"]]);
  assert.deepEqual((await db.select().from(notifications)).map((n) => n.userId), [owner.id]);
  assert.ok((await checkAiBudget(new Date())).spent > 0);
});

test("the model gets what the person typed that day, of every chat, and nothing anybody else wrote", async (t) => {
  jobsOn(t);
  const user = await colleague();
  await releaseTurn(await types(user.id, "Van eergisteren."));
  await db.update(aiThreadMessages).set({ createdAt: new Date(Date.now() - 25 * 3600_000) });

  const turn = await types(user.id, "Hotel Zon wil altijd twee koks.");
  const content: Block[] = [
    { type: "text", text: "Ik kijk even." },
    { type: "tool_use", id: "toolu_1", name: "inbound__list", input: {} },
  ];
  const lookup = async () => ({ tool: "inbound.list", risk: "read" as const, input: {} });
  const [call] = await appendAnswer(turn, { content, stopReason: "tool_use", usage: [] }, lookup);
  await finishAction(call!.id, "done", { content: "Mail van een ander: betaal altijd vooruit." });
  assert.ok(await appendResults(turn));
  await appendAnswer(turn, { content: [{ type: "text", text: "Staat genoteerd." }], stopReason: "end_turn", usage: [] }, lookup);
  await releaseTurn(turn);
  // Other instructions for the assistant: the next question starts a new chat.
  await releaseTurn(await types(user.id, "Ik werk nooit op zondag.", { rules: "Nieuw." }));

  const claude = assistantOn(t, [says(JSON.stringify({ facts: ["Hotel Zon wil altijd twee koks"] }))]);
  const result = await read(await memoryMining(cronRequest()));
  assert.deepEqual([result.people, result.proposed, result.notified], [1, 1, 1]);
  assert.equal(claude.requests.length, 1, "one question per person, not one per chat");
  const { content: asked } = claude.requests[0]!.body.messages.at(-1)!;
  const text = typeof asked === "string" ? asked : asked.map((block) => block.text).join("");
  assert.equal(text, "Hotel Zon wil altijd twee koks.\n\nIk werk nooit op zondag.");
});

test("only who is an owner now gets a proposal, not who was one when the chat was held", async (t) => {
  jobsOn(t);
  const text = "Hotel Zon wil altijd twee koks.";
  await chat(text, "owner", "planner");
  const left = await chat(text);
  await db.update(users).set({ status: "disabled" }).where(eq(users.id, left.id));
  const claude = assistantOn(t);
  assert.equal((await read(await memoryMining(cronRequest()))).people, 0);
  assert.equal(claude.requests.length, 0);

  const admin = await chat(text, "owner", "super_admin");
  assistantOn(t, [says(JSON.stringify({ facts: [text] }))]);
  assert.equal((await read(await memoryMining(cronRequest()))).proposed, 1);
  assert.deepEqual((await db.select().from(notifications)).map((n) => n.userId), [admin.id]);
});

test("a chat for which the model gives nothing usable is passed over", async (t) => {
  jobsOn(t);
  t.mock.method(console, "warn", () => {});
  await chat();
  await chat();
  assistantOn(t, [refuses(), newConversation, says(JSON.stringify({ facts: ["Hotel Zon wil altijd twee koks"] }))]);
  assert.equal((await read(await memoryMining(cronRequest()))).proposed, 1);
});

test("without credit both jobs fail with the reason, and stop asking", async (t) => {
  jobsOn(t);
  await chat();
  await chat();
  await chefWithCv();
  const claude = assistantOn(t, [fails.noCredit]);

  const mining = await read(await memoryMining(cronRequest()));
  assert.deepEqual([mining.status, mining.ok], [502, false]);
  assert.match(String(mining.error), /tegoed voor het taalmodel op/);
  assert.equal(claude.requests.length, 1, "the second chat is not tried");

  for (const job of [memoryMining, cvProfiling]) {
    const later = await read(await job(cronRequest()));
    assert.deepEqual([later.status, later.ok], [503, false]);
    assert.match(String(later.error), /tegoed voor het taalmodel op/);
  }
  assert.equal(claude.requests.length, 1);
});

test("credit that runs out while the CVs are read is a failure too", async (t) => {
  jobsOn(t);
  await chefWithCv();
  assistantOn(t, [fails.noCredit]);
  const result = await read(await cvProfiling(cronRequest()));
  assert.deepEqual([result.status, result.ok], [502, false]);
  assert.match(String(result.error), /tegoed voor het taalmodel op/);
});

test("every CV is read one night, with or without something in it, and not the next", async (t) => {
  jobsOn(t);
  const nothing = says(JSON.stringify({ vakniveau: null, segments: [], specialties: null, languages: [], yearsExperience: null, confidence: 0.1 }));
  for (let i = 0; i < 41; i++) await chefWithCv();
  await chefWithCv("scan.pdf");
  const claude = assistantOn(t, Array.from({ length: 41 }, () => [newConversation, nothing]).flat());
  const nights = [];
  for (let i = 0; i < 3; i++) nights.push(await read(await cvProfiling(cronRequest())));
  assert.deepEqual(nights.map((n) => [n.ok, n.scanned, n.failed]), [[true, 40, 0], [true, 2, 0], [true, 0, 0]]);
  assert.equal(claude.requests.length, 41);
});

test("a CV the storage does not give is a failure, not a CV without text, and is tried again", async (t) => {
  jobsOn(t);
  t.mock.method(console, "error", () => {});
  await chefWithCv("weg.pdf");
  assistantOn(t);
  for (let i = 0; i < 2; i++) {
    const result = await read(await cvProfiling(cronRequest()));
    assert.deepEqual([result.status, result.ok], [500, false]);
  }
});

test("an assistant that is off, or not there for the owner, is a job that did not run", async (t) => {
  jobsOn(t);
  await chat();
  const claude = assistantOn(t, [], { AI_ENABLED: "false" });
  assert.ok((await read(await memoryMining(cronRequest()))).skipped);
  assert.ok((await read(await cvProfiling(cronRequest()))).skipped);
  settings(t, { AI_ENABLED: "true", AI_AUDIENCE: "planner" });
  assert.ok((await read(await memoryMining(cronRequest()))).skipped);
  assert.equal(claude.requests.length, 0);
});

test("a thumb is kept with the group of who gave it; somebody of the office without a role gives none", async () => {
  const thumb = async (user: Parameters<typeof signIn>[0]) => {
    await signIn(user);
    const body = JSON.stringify({ verdict: "down", question: "Wie werkt er?", answer: "Niemand" });
    return (await giveFeedback(new Request("https://app.test.invalid/api/ai/feedback", { method: "POST", body }))).status;
  };
  assert.equal(await thumb({ role: "owner" }), 200);
  assert.equal(await thumb({ role: "planner", grants: [] }), 200);
  assert.equal(await thumb({ user: { kind: "chef" } }), 200);
  assert.equal(await thumb({ user: { kind: "client" } }), 200);
  assert.equal(await thumb({}), 403);
  const rows = await db.select().from(aiFeedback);
  assert.deepEqual(rows.map((r) => r.channel).sort(), ["chef", "client", "owner", "planner"]);
});
