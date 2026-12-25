/** "Wat deed de assistent": what somebody had done in thirty days, in every chat, with the way back. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import { putBack } from "@/app/(admin)/admin/assistant/acties/actions";
import WhatItDidPage from "@/app/(admin)/admin/assistant/acties/page";
import { DELETE as clearChat } from "@/app/api/ai/conversation/route";
import { ownActions } from "@/lib/ai/runtime/store";
import { db } from "@/lib/db/client";
import { aiActions, aiThreads, chefs } from "@/lib/db/schema";

import { calls, newConversation, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";
import { assistantOn, decide, send, settings } from "./_assistant";
import { formOn } from "./_browser-form";
import { show, words } from "./_chef-portal";

useDatabase();

const OLD = "06 11 11 11 11";
const NEW = "06 22 22 22 22";
const page = async () => show(await WhatItDidPage(), "/admin/assistant/acties");
const phone = async (id: string) => (await db.select({ phone: chefs.phone }).from(chefs).where(eq(chefs.id, id)))[0]!.phone;
const formIn = (html: string) => formOn(html.match(/<form.*?<\/form>/s)![0]);

/** The owner had a number changed yesterday, and starts a new chat today. */
async function changedYesterday(t: TestContext) {
  const chef = await makeChef({ fullName: "Chef Een", phone: OLD });
  assistantOn(t, [calls("chefs__update_contact", { chefId: chef.id, phone: NEW }), says("Aangepast."), newConversation, says("Dag.")]);
  const owner = await signIn({ role: "owner" });
  await send({ text: "Het nummer klopt niet" });
  await db.update(aiActions).set({ finishedAt: sql`now() - interval '1 day'` });
  await db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '1 day'` });
  await send({ text: "Goedemorgen" });
  return { chef, owner };
}

test("what was done in a chat of yesterday can still be put back here, once", async (t) => {
  const { chef } = await changedYesterday(t);
  const html = await page();
  assert.match(words(html), /\d\d:\d\d .*Chef Een.* Ongedaan maken/);
  assert.ok(!html.includes(OLD), "the old value is not on the page");
  const form = formIn(html);
  assert.equal(await putBack(null, form), null);
  assert.equal(await phone(chef.id), OLD);
  const after = await page();
  assert.match(words(after), /Ongedaan gemaakt om \d\d:\d\d\./);
  assert.ok(!after.includes("<form"));
  // The same button on a second screen.
  await db.update(chefs).set({ phone: NEW }).where(eq(chefs.id, chef.id));
  assert.equal(await putBack(null, form), null);
  assert.equal(await phone(chef.id), NEW);
});

test("somebody else sees nothing of it and cannot put it back, and neither can who looks along", async (t) => {
  const { chef, owner } = await changedYesterday(t);
  const form = formIn(await page());
  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", owner.id);
  // Only a super_admin can look along.
  const user = (login.session as { user: { id: string; roles?: string[] } }).user;
  const { roles } = user;
  user.roles = ["super_admin"];
  assert.match(words(await page()), /Dit is privé/);
  assert.match((await putBack(null, form))!, /met iemand meekijkt/);
  cookieJar.clear();
  Object.assign(user, { id: (await makeUser({ status: "active" })).id, roles });
  assert.match(words(await page()), /nog niets voor je gedaan/);
  assert.equal(await putBack(null, form), "Deze actie bestaat niet meer.");
  assert.equal(await phone(chef.id), NEW);
});

test("a card that was approved stands there with what came of it; a lookup, a cancelled card and a cleared chat do not", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  const mail = (subject: string) => calls("email__send_to_chef", { chefId: chef.id, subject, body: "Dag" });
  assistantOn(t, [[calls("chefs__find", { query: "Een" }), mail("Rooster"), mail("Andere mail")], says("Klaar.")]);
  const { id: userId } = await signIn({ role: "owner" });
  const { actions } = await send({ text: "Mail Chef Een" });
  await decide(actions![0]!.id, "approve");
  await decide(actions![1]!.id, "cancel");
  const did = async (since = new Date(Date.now() - 86_400_000)) => (await ownActions({ userId, surface: "owner" }, since)).rows;
  assert.deepEqual((await did()).map(({ text, undo }) => [text, undo]), [["E-mail verstuurd naar Chef Een.", null]]);
  assert.deepEqual(await did(new Date(Date.now() + 1000)), []);

  // Carried out, and the server stopped before it could say so.
  await db.update(aiActions).set({ status: "running", result: null, finishedAt: null, startedAt: sql`now() - interval '10 minutes'` }).where(eq(aiActions.id, actions![0]!.id));
  assert.match((await did())[0]!.text, /^Mail naar Chef Een: Het is niet zeker of dit gelukt is/);
  await clearChat();
  assert.deepEqual(await did(), []);
});

test("the page works while the assistant is off, and is for the owner", async (t) => {
  settings(t, { AI_ENABLED: "false" });
  await signIn({ role: "owner" });
  assert.match(words(await page()), /nog niets voor je gedaan/);
  Object.assign((login.session as { user: object }).user, { id: (await makeUser()).id, roles: ["planner"], permissions: [] });
  assert.ok(await redirectOf(WhatItDidPage()));
});
