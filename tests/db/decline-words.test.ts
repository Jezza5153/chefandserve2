/** Why a chef said no, in words. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { placements } from "@/lib/db/schema";
import { getChefDeclineSignals } from "@/lib/domain/intel";
import { en } from "@/lib/i18n/dictionaries/en";
import { nl } from "@/lib/i18n/dictionaries/nl";
import { REJECT_REASONS } from "@/lib/reject-reasons";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift } from "../_support/factories";

useDatabase();

test("every reason a chef can choose has words, in both languages", () => {
  for (const { shiftDetail } of [nl, en]) {
    assert.deepEqual(Object.keys(shiftDetail.decline.reasons).sort(), [...REJECT_REASONS].sort());
    for (const reason of REJECT_REASONS) assert.match(shiftDetail.decline.reasons[reason], /^[^_]{3,}$/, reason);
  }
});

test("the office reads the words the chef chose from, never what is stored", async () => {
  const chef = await makeChef();
  const client = await makeClient();
  for (const declineReason of [...REJECT_REASONS, "iets_van_vroeger"]) {
    const shift = await makeShift({ clientId: client.id });
    await db.insert(placements).values({ chefId: chef.id, shiftId: shift.id, status: "rejected", declineReason });
  }
  const labels = new Map((await getChefDeclineSignals(chef.id)).map((s) => [s.reason, s.label]));
  for (const reason of REJECT_REASONS) assert.equal(labels.get(reason), nl.shiftDetail.decline.reasons[reason]);
  assert.equal(labels.get("iets_van_vroeger"), "Onbekende reden");
});
