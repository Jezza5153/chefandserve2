/** Which chefs the office sees first for a shift, and what it says next to them. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { chefsWithoutLevel, findMatchesForShift, scoreChefForShift } from "@/lib/domain/matching";
import type { Chef } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift } from "../_support/factories";

useDatabase();

type Level = Chef["vakniveau"];

async function ranking(roleNeeded: NonNullable<Level>, levels: Level[]) {
  for (const vakniveau of levels) await makeChef({ vakniveau });
  const shift = await makeShift({ clientId: (await makeClient()).id, roleNeeded });
  return findMatchesForShift(shift.id);
}

test("in the kitchen: the level asked for, then one higher, then one lower", async () => {
  const list = await ranking("sous_chef", ["chef_de_partie", "chef_de_cuisine", "sous_chef"]);
  assert.deepEqual(list.map((m) => m.chef.vakniveau), ["sous_chef", "chef_de_cuisine", "chef_de_partie"]);
});

test("in the dining room the same order holds", async () => {
  const list = await ranking("host", ["runner", "bediening", "host"]);
  assert.deepEqual(list.map((m) => m.chef.vakniveau), ["host", "bediening", "runner"]);
});

test("one level higher is a plus, one level lower a remark for the office, in plain words", async () => {
  const [higher, lower] = await ranking("sous_chef", ["chef_de_partie", "chef_de_cuisine"]);
  assert.match(higher!.reasons.join(), /Eén niveau hoger dan gevraagd: Chef de cuisine/i);
  assert.match(lower!.warnings.join(), /Eén niveau lager dan gevraagd: Chef de partie/i);
  assert.doesNotMatch(lower!.reasons.join(), /niveau/);
  assert.doesNotMatch([...higher!.reasons, ...lower!.warnings].join(), /_/);
});

test("a chef without a level is not ranked, but is named", async () => {
  const chef = await makeChef({ vakniveau: null });
  await makeChef({ vakniveau: null, status: "archived" });
  assert.deepEqual(await ranking("sous_chef", []), []);
  assert.deepEqual(await chefsWithoutLevel(), [{ id: chef.id, fullName: chef.fullName }]);
  const { warnings } = scoreChefForShift(chef, { roleNeeded: "sous_chef", segment: null, city: null });
  assert.deepEqual(warnings, ["Vakniveau is nog niet ingevuld"]);
});
