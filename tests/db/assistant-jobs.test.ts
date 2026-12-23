/** Work the assistant does by itself at night, and the thumbs under its answers. */
import { cronRequest } from "./_ops-settings";
import "./_cv";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import { GET as memoryMining } from "@/app/api/cron/ai-memory-mining/route";
import { GET as cvProfiling } from "@/app/api/cron/cv-profiling/route";
import { POST as giveFeedback } from "@/app/api/ai/feedback/route";
import { recordAiSuccess } from "@/lib/ai/circuit-breaker";
import type { Audience } from "@/lib/ai/config";
import { checkAiBudget } from "@/lib/ai/read-model/ai-usage";
import { cvKeepsFailing, extractChefProfileFromCv } from "@/lib/ai/read-model/chef-cv-extract";
import type { Block } from "@/lib/ai/runtime/step";
import { appendAnswer, appendResults, ask, finishAction, releaseTurn, startTurn } from "@/lib/ai/runtime/store";
import { clearSupplierBlock } from "@/lib/ai/supplier-block";
import { db } from "@/lib/db/client";
import {
  aiFeedback, aiMemoryProposals, aiThreadMessages, chefDocuments, notifications, roles, userRoles, users,
} from "@/lib/db/schema";

import { fails, newConversation, refuses, replies, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeUser, signIn } from "../_support/factories";
import { assistantOn, openAiOn, settings } from "./_assistant";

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
  return chef.id;
}
/** Another file, a second later. */
async function addCv(chefId: string, file: string) {
  await db.insert(chefDocuments).values({ chefId, type: "cv", filename: file, r2Key: `${chefId}/2/${file}`, createdAt: new Date(Date.now() + 1000) });
}
/** An answer with something for the profile in it. */
const READABLE = JSON.stringify({ vakniveau: "sous_chef", segments: [], specialties: null, languages: ["Frans"], yearsExperience: 10, confidence: 0.9 });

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

/** What every night says: the status of the job, and how many CVs it tried. */
async function nights(n: number): Promise<[number, number | undefined][]> {
  const all: [number, number | undefined][] = [];
  for (let i = 0; i < n; i++) {
    const { status, scanned } = await read(await cvProfiling(cronRequest()));
    all.push([status as number, scanned as number | undefined]);
  }
  return all;
}
const FAILS = [500, undefined] as const;
const NOTHING_LEFT = [200, 0] as const;

test("a CV that gives nothing usable is paid for three nights and not a fourth, until there is another file", async (t) => {
  jobsOn(t);
  const chefId = await chefWithCv();
  const claude = assistantOn(t, [
    ...[says("Geen idee."), refuses(), says(JSON.stringify({ vakniveau: "sous_chef" }))].flatMap((bad) => [newConversation, bad]),
    newConversation,
    says(READABLE),
    newConversation,
    says(READABLE),
  ]);
  t.mock.method(console, "warn", () => {});
  assert.deepEqual(await nights(2), [FAILS, FAILS]);
  assert.equal(await cvKeepsFailing(chefId), false);
  assert.deepEqual(await nights(3), [FAILS, NOTHING_LEFT, NOTHING_LEFT]);
  assert.equal(claude.requests.length, 3);

  // Somebody has to look now. Who asks for it by name still gets another try.
  assert.equal(await cvKeepsFailing(chefId), true);
  const asked = await extractChefProfileFromCv(chefId);
  assert.ok(!asked.ok && /drie keer mislukt\. Open het zelf, of vraag om een ander bestand/.test(asked.message));
  assert.equal(claude.requests.length, 3);
  assert.ok((await extractChefProfileFromCv(chefId, { again: true })).ok);

  await addCv(chefId, "cv.pdf");
  assert.equal(await cvKeepsFailing(chefId), false);
  assert.deepEqual(await nights(2), [[200, 1], NOTHING_LEFT]);
  assert.equal(claude.requests.length, 5);
});

test("a CV that was read stays read, also when reading it again goes wrong three times", async (t) => {
  jobsOn(t);
  const chefId = await chefWithCv();
  assistantOn(t, [says(READABLE), ...[1, 2, 3].flatMap(() => [newConversation, says("Geen idee.")])]);
  assert.deepEqual(await nights(1), [[200, 1]]);
  for (let i = 0; i < 3; i++) assert.equal((await extractChefProfileFromCv(chefId, { again: true })).ok, false);
  assert.equal(await cvKeepsFailing(chefId), false);
  const asked = await extractChefProfileFromCv(chefId);
  assert.ok(!asked.ok && asked.reason === "already_read");
  assert.deepEqual(await nights(1), [NOTHING_LEFT]);
});

test("a CV that was paid for but could not be saved counts as well", async (t) => {
  jobsOn(t);
  await chefWithCv();
  await db.execute(sql`alter table profile_suggestions add constraint nothing_goes_in check (id is null)`);
  t.after(() => db.execute(sql`alter table profile_suggestions drop constraint nothing_goes_in`));
  const claude = assistantOn(t, [1, 2, 3].flatMap(() => [newConversation, says(READABLE)]));
  assert.deepEqual(await nights(4), [FAILS, FAILS, FAILS, NOTHING_LEFT]);
  assert.equal(claude.requests.length, 3);
});

test("no credit, a wrong key or a used-up month says nothing about the CV, so it is tried again", async (t) => {
  jobsOn(t);
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const chefId = await chefWithCv();
  const claude = assistantOn(t, [fails.noCredit, fails.badKey, fails.usageLimit, fails.forbidden, newConversation, says(READABLE)]);
  for (let i = 0; i < 4; i++) {
    assert.equal((await nights(1))[0]![0], 502);
    await clearSupplierBlock();
  }
  assert.equal(claude.requests.length, 4);
  assert.equal(await cvKeepsFailing(chefId), false);
  assert.deepEqual(await nights(2), [[200, 1], NOTHING_LEFT]);
});

test("a question the supplier does not take costs nothing and is no try, and neither is a stand-in for the model", async (t) => {
  jobsOn(t);
  t.mock.method(console, "error", () => {});
  const chefId = await chefWithCv();
  openAiOn(t, [{ status: 400, error: { type: "invalid_request_error", message: "Unknown model" } }]);
  // The third time the assistant itself takes a pause of a few minutes.
  assert.deepEqual(await nights(3), [FAILS, FAILS, [502, undefined]]);
  await recordAiSuccess();
  assert.deepEqual(await nights(1), [FAILS]);
  assert.equal(await cvKeepsFailing(chefId), false);
  settings(t, { AI_ENABLED: "true", AI_PROVIDER: "fake" });
  assert.deepEqual(await nights(4), [FAILS, FAILS, FAILS, FAILS]);
  assert.equal(await cvKeepsFailing(chefId), false);
});

test("a file that is not in the storage is left alone after three nights; a storage that is closed is not its fault", async (t) => {
  jobsOn(t);
  t.mock.method(console, "error", () => {});
  assistantOn(t);
  await chefWithCv("weg.pdf");
  // Not a CV without text: the job says that it went wrong.
  assert.deepEqual(await nights(4), [FAILS, FAILS, FAILS, NOTHING_LEFT]);
  await chefWithCv("dicht.pdf");
  assert.deepEqual(await nights(4), [FAILS, FAILS, FAILS, FAILS]);
});

test("a night that stops halfway goes on the next one, and pays for no CV twice", async (t) => {
  jobsOn(t);
  t.mock.method(console, "error", () => {});
  for (let i = 0; i < 3; i++) await chefWithCv();
  const claude = assistantOn(t, [says(READABLE), newConversation, fails.noCredit, ...[1, 2].flatMap(() => [newConversation, says(READABLE)])]);
  const first = await read(await cvProfiling(cronRequest()));
  assert.deepEqual([first.status, first.ok], [502, false]);
  await clearSupplierBlock();
  assert.deepEqual(await nights(2), [[200, 2], NOTHING_LEFT]);
  assert.equal(claude.requests.length, 4);
});

test("one CV that keeps failing does not stop the others", async (t) => {
  jobsOn(t);
  t.mock.method(console, "error", () => {});
  await chefWithCv();
  await chefWithCv("weg.pdf");
  assistantOn(t, [says(READABLE)]);
  const first = await read(await cvProfiling(cronRequest()));
  assert.deepEqual([first.ok, first.scanned, first.failed, first.withReadableCv], [true, 2, 1, 1]);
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
