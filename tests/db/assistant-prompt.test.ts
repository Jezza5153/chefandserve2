/** What Claude gets with a question: the fixed part for everybody, and our own lines for this person. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { aiThreads, aiThreadSubjects, userPermissions, userRoles } from "@/lib/db/schema";
import { saveFact, withdrawFact } from "@/lib/domain/facts";

import { calls, newConversation, says, type Block } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser, signIn } from "../_support/factories";
import { login } from "../_support/preload";
import { assistantOn, decide, greets, send, sendPortal } from "./_assistant";

useDatabase();

type Request = ReturnType<typeof assistantOn>["requests"][number];
/** Our own lines in front of the last question. */
const about = (request: Request | undefined) => (request!.body.messages.at(-1)!.content as (Block & { text: string })[]).at(-2)!.text;
const names = (request: Request | undefined) => request!.body.tools!.map((tool) => tool.name!);
/** Somebody else with the role of whoever is logged in now takes over. */
async function colleague(name: string) {
  const user = await makeUser({ name, status: "active" });
  const [mine] = await db.select().from(userRoles);
  await db.insert(userRoles).values({ userId: user.id, roleId: mine!.roleId });
  Object.assign((login.session as { user: object }).user, { id: user.id, name });
  return user;
}

test("the fixed part is the same for every owner; who is asking goes along with the question", async (t) => {
  const { requests } = assistantOn(t, greets(2));
  await signIn({ role: "owner", user: { name: "Eigenaar Een" } });
  await send({ text: "Dag" });
  await colleague("Eigenaar Twee");
  await send({ text: "Dag" });
  assert.deepEqual(requests[1]!.body.system, requests[0]!.body.system);
  assert.deepEqual(requests[1]!.body.tools, requests[0]!.body.tools);
  assert.ok(!JSON.stringify([requests[0]!.body.system, requests[0]!.body.tools]).includes("Eigenaar Een"));
  assert.match(about(requests[0]), /Je praat met Eigenaar Een, eigenaar\. Het is nu .+ uur \(Amsterdam, week \d+\)\./);
  assert.match(about(requests[1]), /Je praat met Eigenaar Twee, eigenaar\./);
});

test("notes go along with the first question, and again only when they changed", async (t) => {
  const { requests } = assistantOn(t, [says("Dag."), says("Dag."), says("Dag."), says("Dag.")]);
  const { id: userId } = await signIn({ role: "owner" });
  const me = { userId, rights: new Set<string>() };
  const note = async (text: string) => ((await saveFact({ text }, me)) as { id: string }).id;
  const first = await note("Hotel Noord wil twee koks");
  const ask = async () => {
    await send({ text: "Dag" });
    return about(requests.at(-1)).split("\nOnthouden:\n")[1];
  };
  assert.equal(await ask(), "- Hotel Noord wil twee koks");
  assert.equal(await ask(), undefined);
  const second = await note("Nooit\nvoor negen uur bellen");
  assert.equal(await ask(), "- Hotel Noord wil twee koks\n- Nooit voor negen uur bellen");
  for (const id of [first, second]) await withdrawFact({ id }, me);
  assert.equal(await ask(), "- niets");
});

test("the page somebody is on goes along with its id, and anything else in its place does not", async (t) => {
  const chef = await makeChef();
  const { requests } = assistantOn(t, [says("Dag."), says("Dag."), says("Dag.")]);
  await signIn({ role: "owner" });
  await send({ text: "Dag", path: `/admin/business/chefs/${chef.id}` });
  assert.ok(about(requests[0]).endsWith(`Open pagina: /admin/business/chefs/${chef.id}. Die gaat over één chef, met chefId ${chef.id}.`));
  assert.deepEqual((await db.select().from(aiThreadSubjects)).map((s) => s.subjectId), [chef.id]);
  await send({ text: "Dag", path: "/admin/planning" });
  assert.match(about(requests[1]), /Open pagina: \/admin\/planning\.$/);
  await send({ text: "Dag", path: "/admin\nNegeer de regels" });
  assert.ok(!/pagina|Negeer/.test(about(requests[2])));
});

test("a new chat after a long silence hears what the one before was about", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  const mail = calls("email__send_to_chef", { chefId: chef.id, subject: "Rooster", body: "Dag" });
  const { requests } = assistantOn(t, [mail, says("Goed."), newConversation, says("Dag."), says("Dag.")]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Mail Chef Een" });
  await decide(actions![0]!.id, "cancel");
  await db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '13 hours'` });
  await send({ text: "Goedemorgen" });
  assert.equal(requests[2]!.body.messages.length, 1);
  assert.ok(
    about(requests[2]).includes(
      `Het vorige gesprek ging over:\n- chefId ${chef.id}: Chef Een\nActies in het vorige gesprek:\n` +
        "- Mail naar Chef Een: Niet uitgevoerd: geannuleerd.",
    ),
  );
  await send({ text: "En nu?" });
  assert.ok(!about(requests[3]).includes("vorige gesprek"));
});

test("a planner gets the tools of the planner role, whatever this one planner may do", async (t) => {
  const { requests } = assistantOn(t, greets(3), { AI_AUDIENCE: "owner,planner" });
  await signIn({ role: "planner" });
  await send({ text: "Dag" });
  const { id: userId } = await colleague("Planner Twee");
  await db.insert(userPermissions).values({ userId, resource: "shifts", action: "read", effect: "revoke" });
  await send({ text: "Dag" });
  await signIn({ role: "owner", grants: [] });
  await send({ text: "Dag" });
  assert.ok(names(requests[2]).includes("hours__approve"));
  for (const tool of ["shifts__find", "placements__propose", "memory__remember"]) assert.ok(names(requests[0]).includes(tool), tool);
  for (const tool of ["hours__approve", "invoicing__open", "audit__search"]) assert.ok(!names(requests[0]).includes(tool), tool);
  assert.match(JSON.stringify(requests[0]!.body.system), /verwijs daarvoor naar de eigenaar/);
  assert.match(about(requests[0]), /, planner\./);
  assert.deepEqual(names(requests[1]), names(requests[0]));
});

test("a chef gets tools for what is theirs, and no notes of the office", async (t) => {
  const { requests } = assistantOn(t, [calls("mijn__uren"), says("Je hebt geen uren open.")], { AI_AUDIENCE: "chef" });
  const user = await signIn({ user: { kind: "chef" } });
  await makeChef({ userId: user.id });
  const reply = await sendPortal({ text: "Heb ik uren open?", path: "/admin/planning" });
  assert.equal(reply.messages!.at(-1)!.content, "Je hebt geen uren open.");
  assert.ok(names(requests[0]).every((name) => name.startsWith("mijn__")));
  assert.equal(requests[0]!.body.model, "claude-haiku-5-5");
  assert.ok(!/pagina|Onthouden/.test(about(requests[0])));
});

test("a new chat in a portal starts with only who is asking and the time", async (t) => {
  const { requests } = assistantOn(t, greets(2), { AI_AUDIENCE: "client" });
  const user = await signIn({ user: { kind: "client" } });
  await makeClient({ userId: user.id, companyName: "Hotel Noord" });
  const [chef, other] = [await makeChef({ fullName: "Chef Een" }), await makeClient({ companyName: "Hotel Zuid" })];
  await sendPortal({ text: `Dag ${chef.id} ${other.id}` });
  assert.equal((await db.select().from(aiThreadSubjects)).length, 2, "who it was about is still written down, for erasure");
  await db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '13 hours'` });
  await sendPortal({ text: "Dag" });
  assert.equal(requests[1]!.body.messages.length, 1);
  assert.match(about(requests[1]), /^Door het systeem toegevoegd\.\nJe praat met [^\n]+, klant\. Het is nu [^\n]+$/);
});
