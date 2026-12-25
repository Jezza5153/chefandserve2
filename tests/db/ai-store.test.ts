/** The chats with Claude: everything goes back as it was, one answer at a time, and a card is decided once. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { eq, isNull, sql } from "drizzle-orm";

import type { ActionCard } from "@/lib/ai/runtime/action-card";
import { createAnthropicBrain } from "@/lib/ai/runtime/anthropic-brain";
import type { Block, Frozen, StepAnswer, StopReason } from "@/lib/ai/runtime/step";
import {
  appendAnswer,
  appendResults,
  ask,
  cancelAction,
  claimAction,
  clearThread,
  continueTurn,
  endWithoutAnswer,
  finishAction,
  noteSubjects,
  releaseTurn,
  startTurn,
  threadView,
  TurnLostError,
  UNSURE,
  wire,
  type Owner,
  type Prepared,
  type Turn,
} from "@/lib/ai/runtime/store";
import { db } from "@/lib/db/client";
import { aiActions, aiPromptSnapshots, aiThreadMessages, aiThreads, aiThreadSubjects, retentionPolicies } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { erasePersonRows } from "@/lib/domain/privacy-erasure";
import { collectUserData } from "@/lib/domain/privacy-export";
import { resolveSubject } from "@/lib/domain/privacy-subject";

import {
  calls,
  failsSchema,
  fakeClaude,
  fallsBack,
  newConversation,
  pauses,
  refuses,
  replies,
  runsOutOfContext,
  runsOutOfTokens,
  says,
  thinks,
  type Step,
} from "../../scripts/lib/fake-claude";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift, makeUser } from "../_support/factories";
import { stubModule } from "../_support/preload";

useDatabase();
stubModule("dotenv", { config: () => ({}) });

const tool = (name: string) => ({ name, description: name, input_schema: { type: "object", properties: {} } });
/** Keys in an order that a database could change. */
const FROZEN = {
  tools: [tool("find"), tool("send")],
  system: [{ type: "text", text: "Je helpt het kantoor. “Één” → 🍳" }],
  betas: ["server-side-fallback-2026-07-01"],
} as unknown as Frozen;
const START = { provider: "fake" as const, frozen: FROZEN };
const QUESTION = { about: "Kantoor Een, eigenaar, di 22 dec 14:00", text: "Wie kan er vrijdag?" };

const card = (title: string): ActionCard => ({ title, risk: "outbound", lines: [], recipients: [], undo: { can: false } });
/** `find` looks something up, `send` needs approval. */
const prepare = async ({ name, input }: { name: string; input: unknown }): Promise<Prepared> =>
  name === "send"
    ? { tool: "email.send", risk: "outbound", input, card: card(`Mail ${(input as { n?: number }).n ?? ""}`), fingerprint: "f1", sawUntrusted: true }
    : { tool: "chefs.find", risk: "read", input };

const answer = (content: Block[], stopReason: StopReason = "end_turn", input = 10): Pick<StepAnswer, "content" | "stopReason" | "usage"> => ({
  content,
  stopReason,
  usage: [{ model: "claude-opus-5-6", tokens: { input, output: 5, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } }],
});
const send = (n: number, id = `call_${n}`): Block => ({ type: "tool_use", id, name: "send", input: { n } });
const find = (id: string): Block => ({ type: "tool_use", id, name: "find", input: {} });

const office = async (): Promise<Owner> => ({ userId: (await makeUser()).id, surface: "owner" });
const begin = async (owner: Owner): Promise<Turn> => (await startTurn(owner, START))!;
/** A question, and an answer with these cards. The turn is free again. */
async function withCards(owner: Owner, ...n: number[]): Promise<string[]> {
  const turn = await begin(owner);
  await ask(turn, QUESTION);
  const made = await appendAnswer(turn, answer([says("Kijk dit na."), ...n.map((i) => send(i))], "tool_use"), prepare);
  await releaseTurn(turn);
  return made.map((c) => c.id);
}
const later = (interval: string) =>
  db.execute(sql`update ai_actions set expires_at = expires_at - ${interval}::interval, started_at = started_at - ${interval}::interval`);
const lastMessage = async (turn: Turn) => (await wire(turn)).at(-1)!;

/* ----- what goes back ------------------------------------------------------ */

/** The same row of numbers every time. */
function dice(seed: number) {
  const next = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  return { under: (n: number) => Math.floor(next() * n), pick: <T>(list: T[]): T => list[Math.floor(next() * list.length)]! };
}

test("two hundred different turns: every request is the last one with something added", async () => {
  const { under, pick } = dice(20_861);
  let n = 0;
  const found = () => calls("find", { zoek: `INVOER ${++n}` });
  const mail = () => calls("send", { n: ++n });
  const search = (id = `srvtoolu_${++n}`) => ({
    call: { type: "server_tool_use", id, name: "tool_search_tool_bm25", input: { query: "uren" } },
    result: { type: "tool_search_tool_result", tool_use_id: id, content: { type: "tool_search_tool_search_result", tool_references: [] } },
  });
  const thought = () => thinks(`GEDACHTE ${++n}`);
  const some = (make: () => Block) => Array.from({ length: 1 + under(3) }, make);
  const mixed = () => [mail(), ...some(() => pick([found, mail])())].sort(() => under(3) - 1);
  const text = () => says(pick(["Dat is geregeld.", "Één chef: “Jo” 🍳\n\tZie boven.", "Er staan 3 uren open."]));
  const maybe = (block: Block) => (under(2) ? [block] : []);
  const opening = () => [...maybe(thought()), ...maybe(text())];

  type Kind = { script: () => Step[]; then?: "decide" | "stop" | "die"; closes?: true };
  const kinds: Record<string, Kind> = {
    text: { script: () => [[...opening(), text()]] },
    empty: { script: () => [replies(pick([[], [thought()]]))] },
    lookups: { script: () => [[...opening(), ...some(found)], [thought(), found()], text()] },
    cards: { script: () => [[...opening(), ...mixed()], text()], then: "decide" },
    "cards, and then another question": { script: () => [[...opening(), ...mixed()]] },
    "too long": { script: () => [runsOutOfTokens([...opening(), text(), ...pick([[], [found()], [thought()]])])] },
    "context full": { script: () => [runsOutOfContext([thought(), text(), ...maybe(found())])], closes: true },
    refused: { script: () => [refuses("cyber", [...opening()])], closes: true },
    "refused after a lookup": { script: () => [[found()], refuses(null, [text()])], closes: true },
    "handed over": {
      script: () => [fallsBack([text(), ...maybe(found())], { to: "claude-opus-5-5", before: [thought(), text(), found(), search().call] })],
    },
    "wrong shape, then right": { script: () => [failsSchema([thought(), found()]), text()] },
    pause: {
      script: () => {
        const { call, result } = search();
        return [pauses([...opening(), call]), [result, text()]];
      },
    },
    "a tool of Claude waits next to ours": {
      script: () => {
        const { call, result } = search();
        return [[call, found()], [result, text()]];
      },
    },
    "a tool of Claude waits next to a card": { script: () => [[search().call, mail()]], closes: true },
    "stopped before the answer": { script: () => [], then: "stop" },
    "stopped while looking up": { script: () => [[...opening(), ...some(found)]], then: "stop" },
    "cut off while looking up": { script: () => [[...opening(), ...some(found)]], then: "die" },
    "cut off before the answer": { script: () => [], then: "die" },
  };
  const names = Object.keys(kinds);
  const turns = Array.from({ length: 200 }, (_, i) => {
    const name = names[i] ?? pick(names);
    const kind = kinds[name]!;
    let script = kind.script();
    // Handed over with a call: then there is one more step.
    if (name === "handed over" && (script[0] as { blocks: Block[] }).blocks.some((b) => b.type === "tool_use")) script = [...script, text()];
    return { name, ...kind, script };
  });

  const claude = fakeClaude(turns.flatMap(({ script, closes }) => [...script, ...(closes ? [newConversation] : [])]));
  const brain = createAnthropicBrain({ key: "test-key", modelFor: () => "claude-opus-5-6", fetch: claude.fetch });
  const owner = await office();
  const threadOf: string[] = [];

  async function answerSteps(turn: Turn, then: Kind["then"]) {
    for (;;) {
      const given = await brain.step({ job: "office", frozen: turn.frozen, messages: await wire(turn) });
      threadOf.push(turn.threadId);
      const made = await appendAnswer(turn, given, prepare);
      if (given.stopReason === "pause_turn" || given.stopReason === "schema_enforcement_failed") continue;
      if (then === "stop" || then === "die") return;
      for (const c of made) if (!c.waits) await finishAction(c.id, pick(["done", "failed"]), { content: "UITVOER" });
      if (!(await appendResults(turn))) return;
    }
  }

  let previous: { threadId?: string; name?: string; closes?: true } = { closes: true };
  for (const { name, script, then, closes } of turns) {
    const turn = await startTurn(owner, START);
    assert.ok(turn, name);
    assert.equal(turn.threadId !== previous.threadId, previous.closes === true, `after "${previous.name}"`);
    await ask(turn, { ...QUESTION, text: `${name}?` });
    if (script.length > 0) await answerSteps(turn, then);
    if (then === "stop") await endWithoutAnswer(turn, "Gestopt.");
    if (then === "die") await db.update(aiThreads).set({ turnStartedAt: sql`now() - interval '7 minutes'` });
    else await releaseTurn(turn);

    const seen = JSON.stringify(await threadView(owner));
    assert.match(seen, new RegExp(`${name}\\?`));
    assert.doesNotMatch(seen, /GEDACHTE|INVOER|UITVOER|signature|Kantoor Een/, `${name}: only what was said is on the screen`);

    if (then === "decide") {
      const waiting = (await threadView(owner)).actions.filter((a) => a.status === "pending");
      for (const { id } of waiting) {
        assert.equal(await continueTurn(owner), null, "a card still waits");
        if (under(2)) assert.ok((await cancelAction(owner, id)).cancelled);
        else {
          assert.ok((await claimAction(owner, id)).claimed);
          await finishAction(id, pick(["done", "failed"]), { content: "UITVOER", outcome: "Verstuurd." });
        }
      }
      const goesOn = await continueTurn(owner);
      assert.ok(goesOn && (await appendResults(goesOn)), name);
      await answerSteps(goesOn, undefined);
      await releaseTurn(goesOn);
    }
    previous = { threadId: turn.threadId, name, closes };
  }
  claude.done();

  // Not only the same content: the same bytes, or the cache is of no use.
  const before = new Map<string, string>();
  claude.requests.forEach(({ body, betas }, i) => {
    const start = JSON.stringify([body.tools, body.system, betas]);
    const now = start + body.messages.map((m) => JSON.stringify(m)).join();
    assert.ok(now.startsWith(before.get(threadOf[i]!) ?? start), `request ${i + 1}`);
    before.set(threadOf[i]!, now);
  });
  assert.ok(before.size > 5);
});

test("what never changes is stored once and comes back in the same bytes", async () => {
  const [one, two] = [await office(), await office()];
  await withCards(one, 1);
  await withCards(two, 1);
  assert.equal((await db.select().from(aiPromptSnapshots)).length, 1);

  const { actions } = await threadView(one);
  await cancelAction(one, actions[0]!.id);
  const turn = (await continueTurn(one))!;
  assert.equal(JSON.stringify(turn.frozen), JSON.stringify(FROZEN));

  const odd: Block[] = [{ type: "text", zz: 1, text: "Half een emoji \ud83c en \u0000", a: { c: 1, b: [2.5, null] } }];
  await appendResults(turn);
  await appendAnswer(turn, answer(odd), prepare);
  assert.equal(JSON.stringify((await lastMessage(turn)).content), JSON.stringify(odd));
});

test("of an answer that broke off or was handed over only stays what may go back", async () => {
  const thinking = { type: "thinking", thinking: "", signature: "s" };
  const unsigned = { type: "thinking", thinking: "half" };
  const handover = { type: "fallback", from: {}, to: {} };
  const search = { type: "server_tool_use", id: "s1", name: "tool_search_tool_bm25", input: {} };
  const result = { type: "tool_search_tool_result", tool_use_id: "s1", content: {} };
  const line = /te lang|Hier kan ik niet mee helpen/;
  const cases: [StopReason, Block[], Block[]][] = [
    ["max_tokens", [thinking, says("Een"), find("c1")], [thinking, says("Een")]],
    ["max_tokens", [thinking, unsigned], []],
    ["max_tokens", [thinking, says("Een"), thinking, unsigned], [thinking, says("Een")]],
    ["max_tokens", [says("Een"), search, says("")], [says("Een")]],
    ["model_context_window_exceeded", [says("Een"), send(1)], [says("Een")]],
    ["refusal", [thinking, says("Een")], []],
    [
      "tool_use",
      [thinking, says("Een"), send(1), search, handover, thinking, says("Twee"), send(2)],
      [says("Een"), handover, thinking, says("Twee"), send(2)],
    ],
    ["end_turn", [search, result, find("c1"), handover, says("Twee")], [search, result, handover, says("Twee")]],
  ];
  for (const [stop, given, kept] of cases) {
    const turn = await begin(await office());
    await ask(turn, QUESTION);
    const made = await appendAnswer(turn, answer(given, stop), prepare);
    assert.deepEqual(made.map((c) => c.input), kept.filter((b) => b.type === "tool_use").map((b) => b.input));
    const said = (await wire(turn)).slice(1).map((m) => m.content);
    const closed = !["tool_use", "end_turn"].includes(stop);
    if (closed) assert.match(String(said.pop()![0]!.text), line);
    assert.deepEqual(said, kept.length ? [kept] : [], `${stop}: ${JSON.stringify(given)}`);
  }
});

test("the person reads one text, also when another model finished it halfway a word", async () => {
  const owner = await office();
  const turn = await begin(owner);
  await ask(turn, QUESTION);
  const handover = { type: "fallback", from: {}, to: {} };
  await appendAnswer(turn, answer([says("Ik kijk even."), send(1), says("Er zijn dr"), handover, says("ie chefs vrij."), says("Bel ze.")]), prepare);
  assert.equal((await threadView(owner)).messages.at(-1)!.text, "Ik kijk even.\n\nEr zijn drie chefs vrij.\n\nBel ze.");
});

test("a text that was cut in the middle of an emoji does not break the chat", async () => {
  const owner = await office();
  const turn = await begin(owner);
  await ask(turn, { ...QUESTION, text: "Half \ud83c" });
  const half: Block = { type: "tool_use", id: "c1", name: "send", input: { note: "Half \ud83c en \0" } };
  const [made] = await appendAnswer(turn, answer([half], "tool_use"), async (call) => ({ ...(await prepare(call)), card: card("Half \ud83c") }));
  await releaseTurn(turn);
  assert.deepEqual((await claimAction(owner, made!.id)).claimed!.input, { note: "Half \ufffd en " });
  await finishAction(made!.id, "done", { content: "Half \ud83c", outcome: "Half \ud83c" });
  const { messages, actions } = await threadView(owner);
  assert.deepEqual([messages[0]!.text, actions[0]!.card.title, actions[0]!.outcome], ["Half \ufffd", "Half \ufffd", "Half \ufffd"]);
});

test("an answer that does not fit the schema, or paused before the first word, leaves nothing behind", async () => {
  const turn = await begin(await office());
  await ask(turn, QUESTION);
  assert.deepEqual(await appendAnswer(turn, answer([says("Een"), send(1)], "schema_enforcement_failed"), prepare), []);
  assert.deepEqual(await appendAnswer(turn, answer([], "pause_turn"), prepare), []);
  assert.equal((await wire(turn)).length, 1);
  assert.equal((await db.select().from(aiActions)).length, 0);
});

/* ----- when a new thread starts -------------------------------------------- */

test("a chat goes on until it is old, long, changed or no longer accepted", async () => {
  const cases: [string, boolean, (turn: Turn) => Promise<unknown>, (typeof START | { provider: "openai"; frozen: Frozen })?][] = [
    ["a short pause", false, () => db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '11 hours'` })],
    ["a night", true, () => db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '13 hours'` })],
    ["almost too long", false, (turn) => appendAnswer(turn, answer([says("Ja")], "end_turn", 119_000), prepare)],
    ["too long", true, (turn) => appendAnswer(turn, answer([says("Ja")], "end_turn", 119_999), prepare)],
    ["another supplier", true, async () => {}, { provider: "openai", frozen: FROZEN }],
    ["other tools", true, async () => {}, { provider: "fake", frozen: { ...FROZEN, tools: [] } }],
    ["not accepted any more", true, (turn) => releaseTurn(turn, { newThread: true })],
    ["a refused question", true, (turn) => appendAnswer(turn, answer([], "refusal"), prepare)],
  ];
  for (const [why, starts, happens, next = START] of cases) {
    const owner = await office();
    const turn = await begin(owner);
    await ask(turn, QUESTION);
    await happens(turn);
    await releaseTurn(turn);
    const after = await startTurn(owner, next);
    assert.equal(after!.threadId !== turn.threadId, starts, why);
    assert.equal(after!.handover !== null, starts, why);
    assert.equal((await wire(after!)).length === 0, starts, why);
  }
});

test("a new thread hears who the old one was about and what came of the actions", async () => {
  const owner = await office();
  const chef = await makeChef({ fullName: "Jo Voorbeeld" });
  const client = await makeClient({ companyName: "Hotel Proef" });
  const shift = await makeShift({ clientId: client.id, startsAt: new Date("2026-12-24T16:00:00Z"), roleNeeded: "sous_chef" });
  const [sent, waits] = await withCards(owner, 1, 2);
  const { threadId } = await threadView(owner);
  const about = [
    { kind: "chef" as const, id: chef.id },
    { kind: "client" as const, id: client.id },
    { kind: "shift" as const, id: shift.id },
  ];
  await noteSubjects(threadId!, [...about, ...about]);
  await noteSubjects(threadId!, about.slice(0, 1));
  await claimAction(owner, sent!);
  await finishAction(sent!, "done", { content: "ok", outcome: "Verstuurd aan 1 persoon." });
  await db.update(aiThreads).set({ tokens: 150_000 });

  const early = (await startTurn(owner, START))!;
  await releaseTurn(early);
  // That request ended before the question was stored: the next one hears the same.
  const { handover, ...turn } = (await startTurn(owner, START))!;
  assert.equal(turn.threadId, early.threadId);
  assert.deepEqual(handover, early.handover);
  const names = Object.fromEntries(handover!.subjects.map((s) => [s.kind, [s.id, s.name]]));
  assert.deepEqual([names.chef, names.client], [[chef.id, "Jo Voorbeeld"], [client.id, "Hotel Proef"]]);
  assert.match(names.shift![1]!, /^Sous-?chef, do 24 dec, 17:00, Hotel Proef$/i);
  assert.deepEqual(
    handover!.actions.map((a) => [a.card.title, a.status, a.outcome]),
    [
      ["Mail 1", "done", "Verstuurd aan 1 persoon."],
      ["Mail 2", "expired", "Niet uitgevoerd: dit stond te lang klaar. Vraag de assistent het opnieuw klaar te zetten."],
    ],
  );
  assert.equal((await claimAction(owner, waits!)).claimed, null);

  // What it only heard is not told again. Who came up in it is.
  await ask(turn, QUESTION);
  await noteSubjects(turn.threadId, about.slice(0, 1));
  await releaseTurn(turn);
  assert.equal((await startTurn(owner, START))!.handover, null, "the same chat goes on");
  await db.update(aiThreads).set({ tokens: 150_000, turnId: null });
  const third = (await startTurn(owner, START))!;
  assert.deepEqual(third.handover, { subjects: [{ kind: "chef", id: chef.id, name: "Jo Voorbeeld" }], actions: [] });
  const linked = await db.select().from(aiThreadSubjects).where(eq(aiThreadSubjects.threadId, third.threadId));
  assert.deepEqual(linked.map((s) => s.subjectId), [chef.id]);
});

test("somebody who is forgotten is also gone from a chat that only heard about them from the one before", async () => {
  const owner = await office();
  // With the same name twice, the name in a text does not say who it is about.
  const [chef] = [await makeChef({ fullName: "Jo Voorbeeld" }), await makeChef({ fullName: "Jo Voorbeeld" })];
  const first = await begin(owner);
  await ask(first, QUESTION);
  await noteSubjects(first.threadId, [{ kind: "chef", id: chef.id }]);
  await releaseTurn(first, { newThread: true });
  const turn = await begin(owner);
  await ask(turn, { ...QUESTION, about: `Vorig gesprek: Jo Voorbeeld (${chef.id})` });

  const person = await resolveSubject({ userId: null, requesterEmail: chef.email });
  assert.deepEqual(person.sharedNames, ["Jo Voorbeeld"]);
  await withTx((tx) => erasePersonRows(tx, person, new Set()));
  assert.equal((await db.select().from(aiThreads)).length, 0);
  assert.equal((await db.select().from(aiThreadMessages)).length, 0);
  await assert.rejects(appendAnswer(turn, answer([says("Te laat")]), prepare), TurnLostError);
});

test("the export of a person holds what they typed and saw, and not what Claude got", async () => {
  const owner = await office();
  const [id] = await withCards(owner, 1);
  await claimAction(owner, id!);
  await finishAction(id!, "done", { content: "UITVOER", outcome: "Verstuurd." });
  const { sections } = await collectUserData(await resolveSubject({ userId: owner.userId, requesterEmail: null }));
  const messages = sections.aiThreadMessages as { role: string; display: unknown }[];
  assert.deepEqual(messages.map((m) => [m.role, m.display]), [["user", { text: QUESTION.text }], ["assistant", { text: "Kijk dit na." }]]);
  const [action] = sections.aiActions as { preview: ActionCard; status: string; outcome: string }[];
  assert.deepEqual([action!.preview.title, action!.status, action!.outcome], ["Mail 1", "done", "Verstuurd."]);
  assert.doesNotMatch(JSON.stringify(sections), /UITVOER|email\.send|Kantoor Een|call_1/);
});

test("the migration can run a second time", async () => {
  const owner = await office();
  await withCards(owner, 1);
  for (const statement of readFileSync("drizzle/0086_ai_threads.sql", "utf8").split("--> statement-breakpoint")) {
    await db.execute(sql.raw(statement));
  }
  assert.equal((await threadView(owner)).actions.length, 1);
});

test("everybody has a chat of their own on every surface", async () => {
  const [one, two] = [await office(), await office()];
  const three: Owner = { ...one, surface: "planner" };
  const threads = [];
  for (const owner of [one, two, three]) threads.push((await begin(owner)).threadId);
  assert.equal(new Set(threads).size, 3);
});

/* ----- one answer at a time ------------------------------------------------ */

test("two questions at the same moment: one is answered, the other hears that it is busy", async () => {
  const owner = await office();
  for (const moment of ["the first question ever", "a later question"]) {
    const turns = await Promise.all([startTurn(owner, START), startTurn(owner, START)]);
    assert.equal(turns.filter(Boolean).length, 1, moment);
    await releaseTurn(turns.find(Boolean)!);
  }
  // The answer is finished while the second question looks for a place: the chat stays as it is.
  const turn = await begin(owner);
  const [other] = await Promise.all([startTurn(owner, START), releaseTurn(turn)]);
  assert.equal(other, null);
  assert.deepEqual((await db.select().from(aiThreads)).map((r) => [r.id, r.status]), [[turn.threadId, "active"]]);
});

test("a question that would start a new thread waits too while an answer is being made", async () => {
  const owner = await office();
  const turn = await begin(owner);
  assert.equal(await startTurn(owner, { ...START, frozen: { ...FROZEN, tools: [] } }), null);
  await ask(turn, QUESTION);
  assert.equal((await wire(turn)).length, 1);
});

test("a turn that hangs is taken over after six minutes and cannot write any more", async () => {
  const owner = await office();
  const late = await begin(owner);
  await ask(late, QUESTION);
  const [lookup] = await appendAnswer(late, answer([find("c1")], "tool_use"), prepare);
  await db.update(aiThreads).set({ turnStartedAt: sql`now() - interval '5 minutes'` });
  assert.equal(await startTurn(owner, START), null);
  await db.update(aiThreads).set({ turnStartedAt: sql`now() - interval '7 minutes'` });
  const turn = await begin(owner);
  assert.equal(turn.threadId, late.threadId);

  const before = await wire(turn);
  await finishAction(lookup!.id, "done", { content: "Jo" });
  for (const write of [
    () => ask(late, QUESTION),
    () => appendAnswer(late, answer([says("Te laat")]), prepare),
    () => appendAnswer(late, answer([send(1)], "tool_use"), prepare),
    () => appendResults(late),
    () => endWithoutAnswer(late, "Niet gelukt."),
  ]) await assert.rejects(write, TurnLostError);
  await releaseTurn(late);
  assert.deepEqual(await wire(turn), before);
  assert.equal(await startTurn(owner, START), null, "the new turn still holds the thread");

  await ask(turn, { ...QUESTION, text: "Nog een keer" });
  const roles = (await wire(turn)).map((m) => `${m.role}: ${m.content.map((b) => b.type)}`);
  assert.deepEqual(roles, ["user: text,text", "assistant: tool_use", "user: tool_result,text,text"]);

  await appendAnswer(turn, answer([send(1)], "tool_use"), prepare);
  await assert.rejects(endWithoutAnswer(late, "Niet gelukt."), TurnLostError);
  assert.equal((await threadView(owner)).actions[0]!.status, "pending");
});

test("a question that was never answered is followed by a fixed line first", async () => {
  const owner = await office();
  const first = await begin(owner);
  await ask(first, QUESTION);
  await releaseTurn(first);
  const turn = await begin(owner);
  await ask(turn, { ...QUESTION, text: "En nu?" });
  assert.deepEqual((await threadView(owner)).messages, [
    { seq: 0, role: "user", text: QUESTION.text },
    { seq: 1, role: "assistant", text: "Niet gelukt." },
    { seq: 2, role: "user", text: "En nu?" },
  ]);
});

/* ----- cards --------------------------------------------------------------- */

test("two decisions at the same moment: one counts, the other sees how it stands", async () => {
  const owner = await office();
  const [twice, both] = await withCards(owner, 1, 2);
  const claims = await Promise.all([claimAction(owner, twice!), claimAction(owner, twice!)]);
  const won = claims.find((c) => c.claimed)!.claimed!;
  assert.deepEqual([won.tool, won.input, won.fingerprint], ["email.send", { n: 1 }, "f1"]);
  const lost = claims.find((c) => !c.claimed)!;
  assert.deepEqual("view" in lost && [lost.view!.status, lost.view!.outcome], ["running", "Dit wordt nu uitgevoerd."]);

  const [cancelled, claimed] = await Promise.all([cancelAction(owner, both!), claimAction(owner, both!)]);
  assert.equal(cancelled.cancelled, claimed.claimed === null);

  await finishAction(twice!, "done", { content: "id 7", outcome: "Verstuurd." });
  await finishAction(twice!, "failed", { content: "x", outcome: "x" });
  const { cancelled: again, view } = await cancelAction(owner, twice!);
  assert.deepEqual([again, view!.status, view!.outcome], [false, "done", "Verstuurd."]);
  assert.doesNotMatch(JSON.stringify(view), /id 7|email\.send/);
});

test("a card belongs to one person in one chat", async () => {
  const owner = await office();
  const [id] = await withCards(owner, 1);
  for (const other of [await office(), { ...owner, surface: "planner" as const }]) {
    assert.deepEqual(await claimAction(other, id!), { claimed: null, view: null });
    assert.deepEqual(await cancelAction(other, id!), { cancelled: false, view: null });
    assert.equal(await continueTurn(other), null);
  }
  assert.ok((await claimAction(owner, id!)).claimed);
});

test("a card can be decided once the answer is finished", async () => {
  const owner = await office();
  const turn = await begin(owner);
  await ask(turn, QUESTION);
  const [made] = await appendAnswer(turn, answer([send(1), find("c1")], "tool_use"), prepare);
  const early = await claimAction(owner, made!.id);
  assert.equal("view" in early && early.view!.status, "pending");
  await releaseTurn(turn);
  assert.ok((await claimAction(owner, made!.id)).claimed);
});

test("after two hours a card is expired, after six minutes a run is unknown", async () => {
  const owner = await office();
  const [old, lost] = await withCards(owner, 1, 2);
  assert.ok((await claimAction(owner, lost!)).claimed);
  assert.equal(await continueTurn(owner), null);
  await later("7 minutes");
  assert.equal((await claimAction(owner, lost!)).claimed, null, "it never runs again by itself");
  await later("2 hours");
  assert.equal((await claimAction(owner, old!)).claimed, null);
  const view = async () => (await threadView(owner)).actions.map((a) => [a.status, a.outcome]);
  assert.deepEqual(await view(), [
    ["expired", "Niet uitgevoerd: dit stond te lang klaar. Vraag de assistent het opnieuw klaar te zetten."],
    ["unknown", UNSURE],
  ]);

  const turn = (await continueTurn(owner))!;
  await appendResults(turn);
  assert.deepEqual((await lastMessage(turn)).content, [
    { type: "tool_result", tool_use_id: "call_1", content: "Niet uitgevoerd: verlopen." },
    { type: "tool_result", tool_use_id: "call_2", content: "Uitkomst onbekend, controleer eerst.", is_error: true },
  ]);
  // It did end after all: the person gets to see that.
  await finishAction(lost!, "done", { content: "ok", outcome: "Toch verstuurd." });
  assert.deepEqual((await view())[1], ["done", "Toch verstuurd."]);
});

test("Claude hears everything of one answer at once, in the order it asked, and only once", async () => {
  const owner = await office();
  const turn = await begin(owner);
  await ask(turn, QUESTION);
  const made = await appendAnswer(turn, answer([send(1), find("c2"), send(3), find("c4")], "tool_use"), prepare);
  assert.deepEqual(made.map((c) => c.waits), [true, false, true, false]);
  await finishAction(made[1]!.id, "done", { content: "Jo \ud83c" });
  assert.equal(await appendResults(turn), false);
  await releaseTurn(turn);

  assert.ok((await cancelAction(owner, made[2]!.id)).cancelled);
  assert.equal(await continueTurn(owner), null);
  assert.ok((await claimAction(owner, made[0]!.id)).claimed);
  assert.equal(await continueTurn(owner), null);
  await finishAction(made[0]!.id, "done", { content: "Verstuurd.", outcome: "Verstuurd." });

  const winners = (await Promise.all([continueTurn(owner), continueTurn(owner)])).filter(Boolean);
  assert.equal(winners.length, 1);
  assert.equal(await appendResults(winners[0]!), true);
  const { content } = await lastMessage(turn);
  assert.deepEqual(content.map((b) => b.tool_use_id), ["call_1", "c2", "call_3", "c4"]);
  assert.match(String(content[0]!.content), /^Uitgevoerd \(\w\w \d+ \w+, \d\d:\d\d\)\. Verstuurd\.$/);
  assert.match(String(content[2]!.content), /^Niet uitgevoerd: geannuleerd door de gebruiker \(/);
  assert.deepEqual([content[1]!.content, content[3]!.content, content[3]!.is_error], ["Jo \ufffd", "Afgebroken.", true]);

  assert.equal(await appendResults(winners[0]!), false);
  await releaseTurn(winners[0]!);
  assert.equal(await continueTurn(owner), null);
  // What was looked up is not kept twice; what was decided stays.
  assert.deepEqual((await db.select().from(aiActions)).map((a) => a.tool), ["email.send", "email.send"]);
});

test("asking something else is a no to the cards that wait", async () => {
  const owner = await office();
  const [running, waits] = await withCards(owner, 1, 2);
  await claimAction(owner, running!);
  const turn = await begin(owner);
  await ask(turn, { ...QUESTION, text: "Laat maar" });
  const { content } = await lastMessage(turn);
  assert.deepEqual(content.map((b) => b.type), ["tool_result", "tool_result", "text", "text"]);
  assert.match(JSON.stringify(content), /Uitkomst onbekend.*geannuleerd door de gebruiker.*Kantoor Een.*Laat maar/);
  await releaseTurn(turn);
  assert.equal((await claimAction(owner, waits!)).claimed, null);
  assert.deepEqual((await threadView(owner)).actions.map((a) => a.status), ["running", "cancelled"]);
});

test("a cleared chat is gone, and an answer or action that was under way leaves nothing in it", async () => {
  const owner = await office();
  const elsewhere: Owner[] = [await office(), { ...owner, surface: "planner" }];
  for (const other of elsewhere) await withCards(other, 9);
  const kept = await Promise.all(elsewhere.map(threadView));
  const before = await begin(owner);
  await ask(before, { ...QUESTION, text: "Van voor het nieuwe gesprek" });
  await releaseTurn(before, { newThread: true });
  const [runs] = await withCards(owner, 1, 2);
  await claimAction(owner, runs!);
  const turn = await begin(owner);
  await clearThread(owner);
  await assert.rejects(ask(turn, QUESTION), TurnLostError);
  await finishAction(runs!, "done", { content: "aan Jo", outcome: "Verstuurd aan Jo.", undo: [{ kind: "x", data: { was: "Jo" }, label: "de naam" }] });
  await noteSubjects(turn.threadId, [{ kind: "chef", id: "c1" }]);

  assert.deepEqual(await threadView(owner), { threadId: null, messages: [], actions: [] });
  assert.deepEqual(await Promise.all(elsewhere.map(threadView)), kept);
  assert.equal((await db.select().from(aiThreads)).length, 2);
  const rows = await db.select().from(aiActions).where(isNull(aiActions.threadId)).orderBy(aiActions.position);
  assert.deepEqual(rows.map((a) => [a.userId, a.status, a.input, a.preview, a.result, a.fingerprint, a.undo, a.undoUntil]), [
    [owner.userId, "done", null, null, null, null, null, null],
    [owner.userId, "cancelled", null, null, null, null, null, null],
  ]);
  assert.equal((await startTurn(owner, START))!.handover, null);
});

/* ----- how long it is kept ------------------------------------------------- */

test("a chat of the office stays ninety days and one of a portal thirty; of an action only the fact stays", async (t) => {
  const chats: [Owner["surface"], number][] = [["owner", 89], ["planner", 91], ["chef", 31], ["client", 29]];
  for (const [surface, days] of chats) {
    const owner = { ...(await office()), surface };
    await withCards(owner, days);
    const { threadId } = await threadView(owner);
    await noteSubjects(threadId!, [{ kind: "chef", id: "c1" }]);
    await db.update(aiThreads).set({ lastUsedAt: sql`now() - ${`${days} days`}::interval` }).where(eq(aiThreads.id, threadId!));
  }
  await db.insert(retentionPolicies).values({ entityType: "x", retentionPeriod: "1 day", legalBasis: "x" });
  process.env.RETENTION_ENABLED = "true";
  process.env.RETENTION_DRY_RUN = "false";
  const ended = new Promise((resolve) => {
    t.mock.method(process, "exit", ((code: number) => {
      resolve(code);
      return new Promise(() => {}); // the real one does not come back
    }) as never);
  });
  t.after(() => {
    delete process.env.RETENTION_ENABLED;
    delete process.env.RETENTION_DRY_RUN;
  });
  createRequire(join(process.cwd(), "workers/_"))("./retention");
  assert.equal(await ended, 0);

  assert.deepEqual((await db.select().from(aiThreads)).map((r) => r.surface).sort(), ["client", "owner"]);
  assert.equal((await db.select().from(aiThreadMessages)).length, 4);
  assert.equal((await db.select().from(aiThreadSubjects)).length, 2);
  const rows = await db.select().from(aiActions);
  const full = (a: (typeof rows)[number]) => [a.input, a.preview, a.fingerprint].filter((v) => v !== null).length;
  assert.deepEqual(rows.map((a) => [a.threadId !== null, full(a), a.userId !== null, a.tool].join()).sort(), [
    ...["false,0,true,email.send", "false,0,true,email.send"],
    ...["true,3,true,email.send", "true,3,true,email.send"],
  ]);
});
