/** A line of "Klaar voor jou" becomes a card in the chat, without a model and without a word of the browser. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { db } from "@/lib/db/client";
import { aiActions, clients, placements, shifts } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { newConversation, says, type Step } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeShift, makeUser, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { assistantOn, decide, open, openAiOn, prepare, send, settings } from "./_assistant";

useDatabase();

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const on = (t: TestContext, script: Step[] = [], more: Partial<typeof env> = {}) => assistantOn(t, script, { AI_PREPARED_ENABLED: "true", ...more });

/** Hours that a client did not sign for a week. */
async function unsigned() {
  const client = await makeClient({ companyName: "Hotel Noord", email: "noord@test.invalid" });
  const chef = await makeChef({ fullName: "Jo Kok" });
  const shift = await makeShift({ clientId: client.id, status: "completed", startsAt: ago(9), endsAt: ago(8.8) });
  const [placement] = await db.insert(placements).values({ shiftId: shift.id, chefId: chef.id, status: "completed" }).returning();
  const hours = await makeHours({ placementId: placement!.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, startedAt: ago(9), status: "submitted", submittedAt: ago(7) });
  return { client, hours, key: `hours_unsigned:${client.id}` };
}
const LINE = "Hotel Noord heeft 1 urenbriefje nog niet getekend. Het wacht 7 dagen. Herinnering klaarzetten.";

test("a click gives a card with what the database says, no model is asked, and nothing leaves before the yes", async (t) => {
  await signIn({ role: "owner" });
  const { key, hours } = await unsigned();
  const claude = on(t, [newConversation, says("Hotel Noord heeft een herinnering.")]);
  const chat = await prepare(key);
  assert.equal(chat.status, 200, chat.error);
  assert.deepEqual(chat.messages!.map((m) => m.content), [LINE, "Dit staat klaar. Kijk het na en keur het goed, of annuleer het."]);
  const [action, ...more] = chat.actions!;
  assert.equal(more.length, 0);
  assert.equal(action!.card.title, "Herinnering over uren");
  assert.ok(action!.card.lines.some(({ label, value }) => label === "Chef" && value === "Jo Kok"));
  assert.match(action!.card.recipients.join(), /noord@test\.invalid/);
  assert.deepEqual([claude.requests.length, mails.length], [0, 0]);
  assert.deepEqual((await db.select().from(aiActions)).map((a) => [a.tool, a.input, a.status]), [["hours.send_reminder", { hoursId: hours.id }, "pending"]]);

  const after = await decide(action!.id, "approve");
  assert.deepEqual(mails.map((m) => m.to), [["noord@test.invalid"]]);
  assert.equal(after.messages!.at(-1)!.content, "Hotel Noord heeft een herinnering.");
  assert.equal((await prepare(key)).status, 404, "reminded today, so it is off the list");
});

test("the next question goes on in the same chat, and Claude hears what became of the card", async (t) => {
  await signIn({ role: "owner" });
  const { key } = await unsigned();
  const claude = on(t, [newConversation, says("Goed, dan niet."), says("Graag gedaan.")]);
  const chat = await prepare(key);
  await decide(chat.actions![0]!.id, "cancel");
  const { conversationId, messages } = await send({ text: "Dank je", conversationId: chat.conversationId });
  assert.equal(conversationId, chat.conversationId);
  assert.equal(messages!.at(-1)!.content, "Graag gedaan.");
  assert.match(JSON.stringify(claude.requests[0]!.body.messages), /Niet uitgevoerd: geannuleerd door de gebruiker/);
});

test("it works the same with OpenAI as the supplier", async (t) => {
  await signIn({ role: "owner" });
  const { key, hours } = await unsigned();
  const calls = openAiOn(t, ["Klaar."], { AI_PREPARED_ENABLED: "true" });
  const chat = await prepare(key);
  assert.deepEqual([chat.status, calls.length], [200, 0]);
  const after = await decide(chat.actions![0]!.id, "approve");
  assert.equal(after.messages!.at(-1)!.content, "Klaar.");
  assert.equal(mails.length, 1);
  assert.match(JSON.stringify(calls[0]!.messages), new RegExp(`hours__send_reminder.*${hours.id}`));
});

test("a card that waits stays: the second click says so", async (t) => {
  await signIn({ role: "owner" });
  const { key } = await unsigned();
  on(t);
  await prepare(key);
  const again = await prepare(key);
  assert.deepEqual([again.status, again.error], [409, "Er wacht in het gesprek nog een actie op je antwoord. Kies daar eerst ja of nee."]);
  assert.equal((await open()).actions!.length, 1);
});

test("a key that is made up, of a line without a card, or of something this person may not see gives nothing", async (t) => {
  await signIn({ role: "owner" });
  const { client } = await unsigned();
  const [shift] = await db
    .insert(shifts)
    .values({ clientId: client.id, status: "open", startsAt: ago(-5), endsAt: ago(-5.3), roleNeeded: "sous_chef", createdAt: ago(3) })
    .returning();
  on(t);
  for (const wrong of ["hours_unsigned:nobody", `open_shift:${shift!.id}`, "email.send"]) assert.equal((await prepare(wrong)).status, 404, wrong);
  assert.equal((await prepare("")).status, 400);
  assert.deepEqual(await db.select().from(aiActions), []);
});

test("a planner cannot see hours, so there is no card about them either", async (t) => {
  await signIn({ role: "planner" });
  const { key } = await unsigned();
  on(t, [], { AI_AUDIENCE: "owner,planner" });
  assert.equal((await prepare(key)).status, 404);
  assert.deepEqual(await db.select().from(aiActions), []);
});

test("not during 'Bekijk als', not for a chef, and not with the assistant or the list switched off", async (t) => {
  const boss = await signIn({ role: "super_admin" });
  const { key } = await unsigned();
  on(t);
  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", boss.id);
  assert.match((await prepare(key)).error!, /Je bekijkt het systeem als iemand anders/);
  cookieJar.clear();
  assert.equal((await prepare(key)).status, 200);
  settings(t, { AI_ENABLED: "false" });
  assert.equal((await prepare(key)).status, 503);
  settings(t, { AI_ENABLED: "true", AI_PREPARED_ENABLED: undefined });
  assert.equal((await prepare(key)).status, 404);
  await signIn({ user: { kind: "chef" } });
  assert.equal((await prepare(key)).status, 403);
});

test("when a card cannot be made the person hears why, and nothing is put in the chat", async (t) => {
  await signIn({ role: "owner" });
  const { key, client } = await unsigned();
  await db.update(clients).set({ email: null });
  on(t);
  const said = await prepare(key);
  assert.equal(said.status, 409);
  assert.match(said.error!, new RegExp(`^Niet klaargezet: Van ${client.companyName} is geen e-mailadres bekend`));
  assert.deepEqual((await open()).messages, []);
});
