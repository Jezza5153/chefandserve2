/** Where a chef stands on a shift: one list of words for the whole office. */
import assert from "node:assert/strict";
import { test } from "node:test";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import { placementStatusEnum } from "@/lib/db/schema";
import { formatPlacementStatus } from "@/lib/labels";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";

useDatabase();

test("every state has its own words, and one we do not know is no code", () => {
  const states = placementStatusEnum.enumValues;
  const labels = states.map(formatPlacementStatus);
  assert.equal(new Set(labels).size, states.length);
  for (const label of labels) assert.match(label, /^[A-Z][a-z ]+$/);
  assert.ok(!labels.includes("Onbekend"));
  for (const odd of ["iets", "toString", ""]) assert.equal(formatPlacementStatus(odd), "Onbekend");
});

test("the recent shifts on the page of a chef are in those words", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const client = await makeClient();
  for (const status of ["accepted", "no_show"] as const) {
    await makePlacement({ chefId: chef.id, shiftId: (await makeShift({ clientId: client.id })).id, status });
  }
  const text = words(await show(await ChefPage({ params: Promise.resolve({ id: chef.id }), searchParams: Promise.resolve({}) }), "/"));
  assert.match(text, /Zei ja/);
  assert.match(text, /Niet verschenen/);
  assert.doesNotMatch(text, /accepted|no_show/);
});
