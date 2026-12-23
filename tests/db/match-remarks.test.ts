/** What a list of chefs says, with and without a shift in the system: the same level, words for people, a concept is no promise. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { matchChefsToRequirement } from "@/lib/ai/read-model/staffing";
import { db } from "@/lib/db/client";
import { chefAvailability } from "@/lib/db/schema";
import { findMatchesForShift } from "@/lib/domain/matching";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift } from "../_support/factories";

useDatabase();

const DAY = "2099-07-01";
const START = new Date(`${DAY}T08:00:00Z`);

test("a segment is named in words, whether the chef knows it or not", async () => {
  await makeChef({ fullName: "Chef A", vakniveau: "sous_chef", segments: ["fine_dining"] });
  await makeChef({ fullName: "Chef B", vakniveau: "sous_chef", segments: ["hotel"] });
  const shift = await makeShift({ clientId: (await makeClient()).id, segment: "fine_dining" });
  const [knows, other] = await findMatchesForShift(shift.id);
  assert.ok(knows!.reasons.includes("Segment-ervaring: Fine dining"));
  assert.ok(other!.warnings.includes("Niet eerder in segment Fine dining"));
});

test("a search without a shift takes the same chefs as a shift does, and names another trade last", async () => {
  await makeChef({ fullName: "Chef Ander Vak", vakniveau: "bediening" });
  await makeChef({ fullName: "Chef Zonder", vakniveau: null });
  const away = await makeChef({ fullName: "Chef Weg", vakniveau: "sous_chef" });
  await makeChef({ fullName: "Chef Z", vakniveau: "sous_chef" });
  await makeChef({ fullName: "Chef Lager", vakniveau: "chef_de_partie" });
  await db.insert(chefAvailability).values({ chefId: away.id, date: new Date(DAY), available: false });
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  const { matches, nearMisses } = await matchChefsToRequirement({ roleNeeded: "sous_chef", date: DAY });
  assert.deepEqual(matches.map((m) => m.chefName), ["Chef Z", "Chef Lager"]);
  assert.deepEqual((await findMatchesForShift(shift.id)).map((m) => m.chef.fullName), ["Chef Z", "Chef Lager"]);
  assert.deepEqual(nearMisses.map((m) => [m.chefName, m.blockedBy]), [
    ["Chef Weg", "die dag geblokkeerd"],
    ["Chef Ander Vak", "verkeerd vakniveau"],
    ["Chef Zonder", "geen vakniveau ingevuld"],
  ]);
});

test("a concept on another shift that day is something to know, a yes keeps the chef out", async () => {
  for (const [fullName, status] of [["Chef Concept", "draft"], ["Chef Ja", "accepted"]] as const) {
    const chef = await makeChef({ fullName, vakniveau: "sous_chef" });
    const other = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
    await makePlacement({ shiftId: other.id, chefId: chef.id, status });
  }
  const { matches, nearMisses } = await matchChefsToRequirement({ roleNeeded: "sous_chef", date: DAY });
  assert.deepEqual(matches.map((m) => [m.chefName, m.warnings]), [["Chef Concept", ["staat die dag als concept op een andere dienst"]]]);
  assert.deepEqual(nearMisses.map((m) => [m.chefName, m.blockedBy]), [["Chef Ja", "al ingepland op een overlappende dienst"]]);
});
