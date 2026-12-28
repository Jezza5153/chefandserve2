/** The same loop with OpenAI behind it: tools, a card, a yes, and going on after it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { aiThreads } from "@/lib/db/schema";

import { says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { assistantOn, decide, openAiOn, send } from "./_assistant";

useDatabase();

test("a lookup, a card and a yes work, and the model hears each result behind its own call", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  const mail = { chefId: chef.id, subject: "Rooster", body: "Dag" };
  const asked = openAiOn(t, [{ tools: [["chefs.find", { query: "Chef Een" }]] }, { tools: [["email.send_to_chef", mail]] }, "De mail is weg."]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Mail Chef Een" });
  assert.deepEqual([actions!.map((a) => a.card.title), mails.length], [["Mail naar Chef Een"], 0]);
  const done = await decide(actions![0]!.id, "approve");
  assert.equal(mails.length, 1);
  assert.deepEqual(done.messages!.slice(-2).map((m) => m.content), ["E-mail verstuurd naar Chef Een.", "De mail is weg."]);

  const last = asked.at(-1)!.messages;
  assert.deepEqual(last.map((m) => m.role), ["system", "user", "assistant", "tool", "assistant", "tool"]);
  for (const at of [3, 5]) assert.equal(last[at]!.tool_call_id, last[at - 1]!.tool_calls![0]!.id);
  assert.match(last[5]!.content!, /^Uitgevoerd/);
});

test("typing something else is a no here too", async (t) => {
  const chef = await makeChef();
  const asked = openAiOn(t, [{ tools: [["email.send_to_chef", { chefId: chef.id, subject: "Rooster", body: "Dag" }]] }, "Goed."]);
  await signIn({ role: "owner" });
  await send({ text: "Mail de chef" });
  assert.deepEqual((await send({ text: "Laat maar" })).actions, []);
  const [result, question] = asked[1]!.messages.slice(-2);
  assert.match(result!.content!, /^Niet uitgevoerd: geannuleerd/);
  assert.match(question!.content!, /Laat maar$/);
  assert.equal(mails.length, 0);
});

test("a chat with one supplier does not go on with the other", async (t) => {
  openAiOn(t, ["Dag."]);
  await signIn({ role: "owner" });
  await send({ text: "Dag" });
  assistantOn(t, [says("Dag.")]);
  await send({ text: "Dag" });
  const threads = await db.select().from(aiThreads);
  assert.deepEqual(threads.map((x) => [x.provider, x.status]).sort(), [["anthropic", "active"], ["openai", "archived"]]);
});
