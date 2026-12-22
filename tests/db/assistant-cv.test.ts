/** Reading a CV goes past the same gate and the same meter as the chat. */
import assert from "node:assert/strict";
import { test } from "node:test";

import "./_cv";

import { extractChefProfileFromCv } from "@/lib/ai/read-model/chef-cv-extract";
import { rememberSupplierBlock } from "@/lib/ai/supplier-block";
import { checkAiBudget } from "@/lib/ai/read-model/ai-usage";
import { db } from "@/lib/db/client";
import { chefDocuments } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef } from "../_support/factories";
import { assistantOn, settings } from "./_assistant";

useDatabase();

const answer = JSON.stringify({
  vakniveau: "sous_chef",
  segments: [],
  specialties: null,
  languages: ["Frans"],
  yearsExperience: 10,
  confidence: 0.9,
});

test("the newest CV gives the fields of the profile, and the call is counted", async (t) => {
  const chef = await makeChef();
  const cv = { chefId: chef.id, type: "cv" as const };
  await db.insert(chefDocuments).values([
    { ...cv, filename: "oud.pdf", r2Key: "oud.pdf", createdAt: new Date("2025-01-01") },
    { ...cv, filename: "cv.pdf", r2Key: "cv.pdf", createdAt: new Date("2026-01-01") },
  ]);
  const calls = assistantOn(t, [answer]);

  const result = await extractChefProfileFromCv(chef.id);
  assert.deepEqual([result!.fields.languages, result!.fields.yearsExperience], [["frans"], 10]);
  assert.ok(calls[0]!.messages[1]!.content!.includes("spreekt Frans"));
  // 100 tokens in at $2.50 and 10 out at $15 per million.
  assert.ok(Math.abs((await checkAiBudget(new Date())).spent - 0.0004) < 1e-9);

  // Switched off, or no credit: nothing leaves.
  settings(t, { AI_ENABLED: "false" });
  assert.equal(await extractChefProfileFromCv(chef.id), null);
  settings(t, { AI_ENABLED: "true" });
  await rememberSupplierBlock("no_credit");
  assert.equal(await extractChefProfileFromCv(chef.id), null);
  assert.equal(calls.length, 1);
});
