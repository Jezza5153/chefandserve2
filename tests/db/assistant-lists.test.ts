/**
 * Several things on one card. Nothing happens that the person did not see and leave ticked, one that is
 * refused does not stop the others, and the outcome says of every line how it ended.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, type TestContext } from "node:test";

import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { CARDS, prepareAction, type CardItem } from "@/lib/ai/runtime/action-card";
import { whenTicked } from "@/lib/ai/runtime/card-words";
import { NoCard, noUndo, UNDO, type Draft } from "@/lib/ai/runtime/cards/find";
import { runLines } from "@/lib/ai/runtime/lines";
import { chefContactSteps } from "@/lib/ai/runtime/undo/chefs";
import { ACTING } from "@/lib/ai/tools";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { aiActions, auditLog, chefs } from "@/lib/db/schema";
import { updateChefContact } from "@/lib/domain/chef-edit";
import { env } from "@/lib/env";

import { calls, says, type Block } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, signIn } from "../_support/factories";
import { assistantOn, decide, open, send, undo } from "./_assistant";

useDatabase();

/* ----- a tool that is only here: move chefs to another town ------------------- */

type Move = { chefIds: string[]; city: string };
/** What the tool got, and what goes wrong in it. */
let got: string[][] = [];
let goesWrong: Record<string, "refused" | "breaks"> = {};
/** What the card says besides its lines. */
let shape: Partial<Draft> = {};
let max: number | undefined;

const move = defineTool({
  name: "proef.verhuizen",
  title: "Chefs verhuizen",
  description: "Alleen in deze proef: geeft een aantal chefs een andere woonplaats.",
  risk: "outbound",
  permission: { resource: "chefs", action: "write" },
  input: z.object({ chefIds: z.array(z.string()).min(1).describe("Welke chefs"), city: z.string().describe("De nieuwe woonplaats") }),
  run: async ({ chefIds, city }: Move, ctx) => {
    got.push(chefIds);
    const ran = await runLines(chefIds, async (chefId) => {
      if (goesWrong[chefId] === "breaks") throw new Error("connection lost");
      if (goesWrong[chefId] === "refused") return { ok: false, why: "zit in de payroll" };
      const done = await updateChefContact({ chefId, city, editorUserId: ctx.actor.requestedByUserId });
      return done.ok ? { ok: true, undo: chefContactSteps(done), ids: [chefId] } : { ok: false, why: done.error };
    });
    return { data: null, summary: "Verwerkt.", ...ran };
  },
});

async function card({ chefIds, city }: Move): Promise<Draft> {
  const rows = await db.select({ id: chefs.id, name: chefs.fullName, city: chefs.city }).from(chefs).where(inArray(chefs.id, chefIds));
  const items = chefIds.map((id): CardItem => {
    const chef = rows.find((row) => row.id === id);
    if (!chef) throw new NoCard("Een van deze chefs bestaat niet.");
    return { label: `${chef.name} uit ${chef.city}`, ...(chef.city === city && { leftOut: "woont daar al" }) };
  });
  return { title: "Chefs verhuizen", undo: UNDO, lines: [["Naar", city]], list: { field: "chefIds", values: chefIds, items, max }, ...shape };
}

beforeEach(() => {
  got = [];
  goesWrong = {};
  shape = {};
  max = undefined;
  ACTING.office.tools.push(move);
  CARDS[move.name] = card as (typeof CARDS)[string];
});
afterEach(() => {
  ACTING.office.tools.pop();
  delete CARDS[move.name];
});

const NAMES = ["Jo", "Kim", "Lou", "Max", "Noa"];
/** The owner gets a card with a line for each chef. `towns`: where they live now. */
async function listed(t: TestContext, { towns = NAMES.map(() => "Utrecht"), next = ["Goed."] }: { towns?: string[]; next?: string[] } = {}) {
  const people = [];
  for (const [i, city] of towns.entries()) people.push(await makeChef({ fullName: NAMES[i] ?? `Chef ${i}`, city }));
  const ids = people.map(({ id }) => id);
  const claude = assistantOn(t, [calls("proef__verhuizen", { chefIds: ids, city: "Haarlem" }), ...next.map((text) => says(text))], { AI_ACTS: "office" });
  await signIn({ role: "owner" });
  const reply = await send({ text: "Ze wonen nu in Haarlem" });
  return { ids, claude, reply, action: reply.actions![0]! };
}
const livesIn = async () => Object.fromEntries((await db.select({ name: chefs.fullName, city: chefs.city }).from(chefs)).map(({ name, city }) => [name, city]));
const outcomeOf = ({ messages }: Awaited<ReturnType<typeof decide>>) => messages!.find((m) => m.content.startsWith("Chefs verhuizen: "))!;

/* ----- the card -------------------------------------------------------------- */

test("every thing has its own line, and what cannot be done stands there with the reason", async (t) => {
  const { ids, reply, action } = await listed(t, { towns: ["Utrecht", "Haarlem", "Zeist"] });
  assert.deepEqual(action.card.items, [
    { label: "Jo uit Utrecht" },
    { label: "Kim uit Haarlem", leftOut: "woont daar al" },
    { label: "Lou uit Zeist" },
  ]);
  assert.ok(!ids.some((id) => JSON.stringify(reply.actions).includes(id)), "no id goes to the browser");

  const done = await decide(action.id, "approve");
  assert.deepEqual(got, [[ids[0], ids[2]]], "the tool does not even hear of the other one");
  assert.equal(outcomeOf(done).content, "Chefs verhuizen: 2 van 3 gedaan: Jo uit Utrecht; Lou uit Zeist. Overgeslagen: Kim uit Haarlem (woont daar al).");
});

test("more than 25 lines, or more than the tool allows, is no card; the same thing twice is one line", async () => {
  const user = await signIn({ role: "owner" });
  const ids: string[] = [];
  for (let i = 0; i < 26; i++) ids.push((await makeChef({ city: "Utrecht" })).id);
  const prepared = (chefIds: string[]) => prepareAction(move, { chefIds, city: "Haarlem" }, user.id);
  const refused = await prepared(ids);
  assert.deepEqual(refused, { ok: false, error: "Op één kaart passen hoogstens 25 regels, en dit zijn er 26. Doe het in delen." });
  assert.equal((await prepared(ids.slice(1))).ok, true);
  max = 10;
  assert.match(JSON.stringify(await prepared(ids.slice(0, 11))), /hoogstens 10 regels, en dit zijn er 11/);
  max = 100;
  assert.equal((await prepared(ids)).ok, false, "a tool cannot allow more");

  const twice = await prepared([ids[0]!, ids[1]!, ids[0]!]);
  assert.ok(twice.ok && twice.card.items!.length === 2);
  assert.deepEqual((twice.input as Move).chefIds, [ids[0], ids[1]]);
});

test("when none of it can be done there is no card, and the assistant hears why", async (t) => {
  const { claude, reply } = await listed(t, { towns: ["Haarlem", "Haarlem"] });
  assert.deepEqual(reply.actions, []);
  const [result] = claude.requests[1]!.body.messages.at(-1)!.content as (Block & { content: string })[];
  assert.match(result!.content, /Er is niets dat nu kan: Jo uit Haarlem \(woont daar al\); Kim uit Haarlem \(woont daar al\)\./);
});

/* ----- the ticks ------------------------------------------------------------- */

test("a line without a tick is not touched, and never gets to the tool", async (t) => {
  const { ids, action } = await listed(t);
  const done = await decide(action.id, "approve", undefined, [1, 3]);
  assert.deepEqual(got, [[ids[0], ids[2], ids[4]]]);
  assert.deepEqual(await livesIn(), { Jo: "Haarlem", Kim: "Utrecht", Lou: "Haarlem", Max: "Utrecht", Noa: "Haarlem" });
  assert.match(outcomeOf(done).content, /^Chefs verhuizen: 3 van 5 gedaan: .* Overgeslagen: Kim uit Utrecht \(niet aangevinkt\); Max uit Utrecht \(niet aangevinkt\)\.$/);
});

test("a line that is not on the card, or no line at all, is refused and the card still waits", async (t) => {
  const { action } = await listed(t, { next: [] });
  const wrong = await Promise.all([[5], [-1], [0.5], ["0"], [0, 1, 2, 3, 4]].map((leaveOut) => decide(action.id, "approve", undefined, leaveOut as number[])));
  assert.deepEqual(wrong.map(({ status }) => status), [400, 400, 400, 400, 400]);
  assert.equal(wrong[0]!.error, "Deze regel staat niet op de kaart. Er is niets uitgevoerd.");
  assert.equal(wrong[4]!.error, "Vink minstens één regel aan. Er is niets uitgevoerd.");
  assert.deepEqual([got, (await open()).actions!.map((a) => a.status)], [[], ["pending"]]);
});

test("a card without lines takes no places", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [calls("email__send_to_chef", { chefId: chef.id, subject: "Rooster", body: "Dag" })]);
  await signIn({ role: "owner" });
  const [action] = (await send({ text: "Mail de chef" })).actions!;
  assert.equal((await decide(action!.id, "approve", undefined, [0])).status, 400);
});

/* ----- when something goes wrong --------------------------------------------- */

test("the third of five is refused: four are done, and it says why the third is not", async (t) => {
  const { ids, action } = await listed(t);
  goesWrong[ids[2]!] = "refused";
  const done = await decide(action.id, "approve");
  assert.equal(
    outcomeOf(done).content,
    "Chefs verhuizen: 4 van 5 gedaan: Jo uit Utrecht; Kim uit Utrecht; Max uit Utrecht; Noa uit Utrecht. Overgeslagen: Lou uit Utrecht (zit in de payroll).",
  );
  assert.equal(outcomeOf(done).rest, undefined);
  assert.equal((await livesIn()).Lou, "Utrecht");
});

test("the third of five breaks: the first two stay, the last two are not tried and come back only when asked", async (t) => {
  t.mock.method(console, "error", () => {});
  const { ids, claude, action } = await listed(t);
  goesWrong[ids[2]!] = "breaks";
  const done = await decide(action.id, "approve");
  const { content, rest } = outcomeOf(done);
  assert.equal(
    content,
    "Chefs verhuizen: 2 van 5 gedaan: Jo uit Utrecht; Kim uit Utrecht. Niet zeker: Lou uit Utrecht. Controleer dat eerst. Niet geprobeerd: Max uit Utrecht; Noa uit Utrecht.",
  );
  assert.deepEqual(await livesIn(), { Jo: "Haarlem", Kim: "Haarlem", Lou: "Utrecht", Max: "Utrecht", Noa: "Utrecht" });
  assert.deepEqual([got.length, done.actions], [1, []], "nothing runs by itself");

  // The model hears which ones, so it can put exactly those on a new card.
  const [heard] = claude.requests[1]!.body.messages.at(-1)!.content as (Block & { content: string })[];
  assert.ok(heard!.content.includes(JSON.stringify([ids[3], ids[4]])));
  assert.equal(rest, 'Zet de rest klaar van "Chefs verhuizen": alleen wat nog niet geprobeerd is.');
});

test("the button for the rest is gone once something else was asked", async (t) => {
  t.mock.method(console, "error", () => {});
  const { ids, action } = await listed(t, { next: ["Goed.", "Dag."] });
  goesWrong[ids[0]!] = "breaks";
  const failed = await decide(action.id, "approve");
  assert.ok(outcomeOf(failed).rest);
  assert.equal((await db.select().from(aiActions).where(eq(aiActions.id, action.id)))[0]!.status, "failed", "nothing of it was certain");
  assert.equal(outcomeOf(await send({ text: "Laat maar" })).rest, undefined);
});

/* ----- the facts changed in the meantime ------------------------------------- */

test("on an internal list only the changed line drops out", async (t) => {
  const { ids, action } = await listed(t);
  await db.update(chefs).set({ city: "Zeist" }).where(eq(chefs.id, ids[1]!));
  await db.update(chefs).set({ city: "Haarlem" }).where(eq(chefs.id, ids[3]!));
  const done = await decide(action.id, "approve");
  assert.deepEqual(got, [[ids[0], ids[2], ids[4]]]);
  assert.match(outcomeOf(done).content, /Overgeslagen: Kim uit Utrecht \(intussen veranderd\); Max uit Utrecht \(woont daar al\)\.$/);
});

const others: [what: string, more: Partial<Draft>, risk: "outbound" | "financial"][] = [
  ["a message", { recipients: ["Hotel Noord <noord@test.invalid>"] }, "outbound"],
  ["money", { recipients: [] }, "financial"],
];
for (const [what, more, risk] of others) {
  test(`with ${what} on it the whole card is refused when one line changed`, async (t) => {
    shape = { ...more, undo: noUndo() };
    const { risk: before } = move;
    move.risk = risk;
    t.after(() => void (move.risk = before));
    ACTING.office.tools.splice(-1, 1, { ...move });
    const { ids, action } = await listed(t);
    await db.update(chefs).set({ city: "Zeist" }).where(eq(chefs.id, ids[1]!));
    const done = await decide(action.id, "approve");
    assert.deepEqual(got, []);
    assert.ok(done.messages!.some((m) => m.content.startsWith("Er is niets uitgevoerd. De gegevens zijn intussen veranderd.")));
  });
}

test("when something else on the card changed than a line, nothing is carried out", async (t) => {
  const { action } = await listed(t);
  shape = { lines: [["Naar", "Haarlem-Noord"]] };
  await decide(action.id, "approve");
  assert.deepEqual(got, []);
});

/* ----- after it -------------------------------------------------------------- */

test("the log has every id that was touched, how each line ended, and the action", async (t) => {
  const { ids, action } = await listed(t, { towns: ["Utrecht", "Utrecht", "Utrecht"] });
  goesWrong[ids[1]!] = "refused";
  await decide(action.id, "approve");
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "ai.tool_completed"));
  const { detail } = line!.after as { detail: { ids: string[]; lines: string[]; action: string } };
  assert.deepEqual([[...detail.ids].sort(), detail.lines, detail.action], [[...ids].sort(), ["done", "skipped", "done"], action.id]);
});

test("one click puts back only what was done", async (t) => {
  const { ids, action } = await listed(t, { towns: ["Utrecht", "Zeist", "Breda"] });
  goesWrong[ids[1]!] = "refused";
  await decide(action.id, "approve", undefined, []);
  assert.deepEqual(await livesIn(), { Jo: "Haarlem", Kim: "Zeist", Lou: "Haarlem" });
  assert.equal((await undo(action.id)).outcome, "Ongedaan gemaakt: de woonplaats van Lou; de woonplaats van Jo.");
  assert.deepEqual(await livesIn(), { Jo: "Utrecht", Kim: "Zeist", Lou: "Breda" });
});

/* ----- the same card on two screens ------------------------------------------- */

test("a card that is approved on two screens with other ticks runs once, with the ticks of one of them", async (t) => {
  const { ids, action } = await listed(t);
  const both = await Promise.all([[0], [1]].map((leaveOut) => decide(action.id, "approve", undefined, leaveOut)));
  assert.equal(got.length, 1);
  assert.ok([[0], [1]].some(([out]) => JSON.stringify(got[0]) === JSON.stringify(ids.filter((_, i) => i !== out))));
  assert.ok(both.some(({ status }) => status === 200));
  await decide(action.id, "approve", undefined, []);
  assert.equal(got.length, 1, "a later yes only shows the outcome");
  assert.equal(Object.values(await livesIn()).filter((city) => city === "Haarlem").length, 4);
});

test("who hears about the card as a whole stays on it, whatever is ticked", async () => {
  const [office, chef] = ["Hotel Noord <noord@test.invalid>", "Chef Een <een@test.invalid>"];
  CARDS[move.name] = async (input) => {
    const { list, ...draft } = await card(input as Move);
    return { ...draft, recipients: [office], list: { ...list!, items: list!.items.map((item, i) => ({ ...item, recipients: i ? [chef] : [office, chef] })) } };
  };
  const user = await signIn({ role: "owner" });
  const chefIds = [(await makeChef({ city: "Utrecht" })).id, (await makeChef({ city: "Utrecht" })).id];
  const prepared = await prepareAction(move, { chefIds, city: "Haarlem" }, user.id);
  assert.ok(prepared.ok);
  assert.deepEqual(prepared.card.recipients, [office, chef]);
  const left = (leaveOut: number[]) => whenTicked({ card: prepared.card, yes: "", sure: null }, leaveOut).recipients;
  assert.deepEqual([left([0]), left([1]), left([0, 1])], [[office, chef], [office, chef], [office]]);
});

test("a card that waits is not carried out once the assistant may no longer act in that area", async (t) => {
  const { action } = await listed(t);
  env.AI_ACTS = "planning";
  const done = await decide(action.id, "approve");
  assert.deepEqual(got, []);
  assert.ok(done.messages!.some((m) => m.content.includes("Deze actie bestaat niet meer. Er is niets uitgevoerd.")));
});
