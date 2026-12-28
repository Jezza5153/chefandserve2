/** The list of chefs for a shift stands still, and an offer names the rate that chef gets. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, placements } from "@/lib/db/schema";
import { applyFavoriteBlockedOrder, findMatchesForShift, sendProposalNotifications } from "@/lib/domain/matching";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift } from "../_support/factories";
import { mails } from "../_support/preload";

useDatabase();

test("chefs with the same score stand by name, and stay there when a row is written again", async () => {
  for (const fullName of ["Chef C", "Chef A", "Chef D", "Chef B", "Chef A"]) await makeChef({ fullName, vakniveau: "sous_chef" });
  const best = await makeChef({ fullName: "Chef Z", vakniveau: "sous_chef", yearsExperience: 12 });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const list = async () => (await findMatchesForShift(shift.id)).map((m) => m.chef);
  const first = await list();
  assert.equal(first[0]!.id, best.id);
  assert.deepEqual(first.slice(1).map((c) => c.fullName), ["Chef A", "Chef A", "Chef B", "Chef C", "Chef D"]);
  assert.ok(first[1]!.id < first[2]!.id);
  // The database gives a row that was just written last.
  await db.update(chefs).set({ city: "Leiden" }).where(eq(chefs.id, first[1]!.id));
  assert.deepEqual((await list()).map((c) => c.id), first.map((c) => c.id));

  const ordered = applyFavoriteBlockedOrder(await findMatchesForShift(shift.id), new Set([first[4]!.id]), new Set());
  assert.deepEqual(ordered.map((m) => m.chef.id), [4, 0, 1, 2, 3, 5].map((i) => first[i]!.id));
});

test("the proposal mail names the own rate of this chef, else that of the shift", async () => {
  const shift = await makeShift({ clientId: (await makeClient()).id, chefRateCents: 2800, clientRateCents: 4500 });
  for (const [own, text] of [[3150, "31,50"], [null, "28"]] as const) {
    const chef = await makeChef();
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" });
    // An own rate that was agreed before the offer went out.
    await db.update(placements).set({ chefRateCents: own }).where(eq(placements.id, placement.id));
    await sendProposalNotifications(placement.id);
    const { html } = mails.find((m) => m.to.includes(chef.email!))!;
    assert.ok(html.includes(text), text);
    assert.ok(!html.includes(own ? "28,00" : "31,50"));
    assert.ok(!html.includes("45,00"));
  }
});
