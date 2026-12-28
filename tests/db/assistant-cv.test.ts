/** Reading a CV goes past the same gate and the same meter as the chat. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import "./_cv";

import { extractChefProfileFromCv } from "@/lib/ai/read-model/chef-cv-extract";
import { rememberSupplierBlock } from "@/lib/ai/supplier-block";
import { checkAiBudget } from "@/lib/ai/read-model/ai-usage";
import { db } from "@/lib/db/client";
import { chefDocuments } from "@/lib/db/schema";

import { fails, newConversation, replies, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef } from "../_support/factories";
import { assistantOn, openAiOn, settings } from "./_assistant";
import { actor, ask, refusal } from "./_tools";

useDatabase();

const answer = JSON.stringify({
  vakniveau: "sous_chef",
  segments: [],
  specialties: null,
  languages: ["Frans"],
  yearsExperience: 10,
  confidence: 0.9,
});

async function readCv(chefId: string) {
  const result = await extractChefProfileFromCv(chefId);
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}
async function whyNot(chefId: string): Promise<string> {
  const result = await extractChefProfileFromCv(chefId);
  assert.ok(!result.ok);
  return `${result.reason}: ${result.message}`;
}

test("the newest CV gives the fields of the profile, and the call is counted", async (t) => {
  const chef = await makeChef();
  const cv = { chefId: chef.id, type: "cv" as const };
  await db.insert(chefDocuments).values([
    { ...cv, filename: "oud.pdf", r2Key: "oud.pdf", createdAt: new Date("2025-01-01") },
    { ...cv, filename: "cv.pdf", r2Key: "cv.pdf", createdAt: new Date("2026-01-01") },
  ]);
  const claude = assistantOn(t, [replies(says(answer), { input: 100, output: 10 })]);

  const { fields } = await readCv(chef.id);
  assert.deepEqual([fields.languages, fields.yearsExperience], [["frans"], 10]);
  const { model, messages } = claude.requests[0]!.body;
  assert.ok(JSON.stringify(messages).includes("spreekt Frans"));
  assert.equal(model, "claude-haiku-5-5");
  assert.ok((await checkAiBudget(new Date())).spent > 0);

  // Switched off, or no credit: nothing leaves.
  settings(t, { AI_ENABLED: "false" });
  assert.match(await whyNot(chef.id), /^failed: De assistent staat uit/);
  settings(t, { AI_ENABLED: "true" });
  await rememberSupplierBlock("no_credit");
  assert.match(await whyNot(chef.id), /^failed: .*tegoed voor het taalmodel op/);
  assert.equal(claude.requests.length, 1);
});

test("OpenAI reads a CV too", async (t) => {
  const chef = await makeChef();
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "cv", filename: "cv.pdf", r2Key: "cv.pdf" });
  const asked = openAiOn(t, [answer]);
  assert.deepEqual((await readCv(chef.id)).fields.languages, ["frans"]);
  assert.ok(asked[0]!.messages[1]!.content!.includes("spreekt Frans"));
  // 100 tokens in at $2.50 and 10 out at $15 per million.
  assert.ok(Math.abs((await checkAiBudget(new Date())).spent - 0.0004) < 1e-9);
});

/* ----- asked in the chat ---------------------------------------------------- */

const TOOL = "chefs.enrich_from_cv";
async function chefWith(t: TestContext, file: string) {
  process.env.CV_AI_PROFILING_ENABLED = "true";
  t.after(() => delete process.env.CV_AI_PROFILING_ENABLED);
  settings(t, { CV_AI_PROFILING_ENABLED: "true" });
  const chef = await makeChef();
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "cv", filename: file, r2Key: file });
  return { chefId: chef.id };
}

test("a CV is read once; only when somebody asks for it, or with a new CV, it is read again", async (t) => {
  const input = await chefWith(t, "cv.pdf");
  const claude = assistantOn(t, [says(answer), newConversation, says(answer), newConversation, says(answer)]);
  const ctx = await actor();
  assert.match((await ask(TOOL, input, ctx)).summary, /voorstel\(len\) klaar/);
  assert.match((await ask(TOOL, input, ctx)).summary, /Dit CV is al gelezen, op \d+ \w+ \d{4}\. Wat eruit kwam staat op de chefpagina/);
  assert.equal(claude.requests.length, 1);

  assert.match((await ask(TOOL, { ...input, again: true }, ctx)).summary, /voorstel\(len\) klaar/);
  assert.equal(claude.requests.length, 2);
  await db.insert(chefDocuments).values({ ...input, type: "cv", filename: "x", r2Key: "oud.pdf", createdAt: new Date(Date.now() + 1000) });
  await ask(TOOL, input, ctx);
  assert.equal(claude.requests.length, 3);
});

test("no CV, a photo of a CV, a file that is away and a model that fails are four different answers", async (t) => {
  t.mock.method(console, "error", () => {});
  const photo = await chefWith(t, "scan.pdf");
  const away = await chefWith(t, "weg.pdf");
  const fine = await chefWith(t, "cv.pdf");
  assistantOn(t, [fails.noCredit]);
  const ctx = await actor();
  assert.match((await ask(TOOL, { chefId: (await makeChef()).id }, ctx)).summary, /geen CV in zijn dossier/);
  assert.match((await ask(TOOL, photo, ctx)).summary, /geen tekst die ik kan lezen, .*foto of scan/);
  assert.match(await refusal(TOOL, away, ctx), /niet op te halen uit de bestandsopslag/);
  assert.match(await refusal(TOOL, fine, ctx), /taalmodel kon het CV nu niet lezen/);
});
