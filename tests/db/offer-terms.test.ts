/** What an offer looked like before the shift changed belongs to that one question, and goes when it is answered. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { placements } from "@/lib/db/schema";
import { proposePlacement } from "@/lib/domain/matching";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { publishDraftsForPeriod } from "@/lib/domain/roster-publish";

import { useDatabase } from "../_support/db";
import { makeJob, makeUser } from "../_support/factories";

useDatabase();

const EARLIER = { roleNeeded: "commis" };
const rowOf = async (id: string) => (await db.select().from(placements).where(eq(placements.id, id)))[0]!;

for (const newStatus of ["accepted", "rejected", "confirmed"] as const) {
  test(`the office answers for the chef (${newStatus}): the earlier shift is not shown again at a later offer`, async () => {
    const actor = await makeUser();
    const { placement } = await makeJob({ shift: { status: "open" }, placement: { status: "proposed", changedFrom: EARLIER } });
    const answered = await transitionPlacement({ placementId: placement.id, newStatus, actorUserId: actor.id });
    assert.ok(answered.ok && answered.changed);
    const row = await rowOf(placement.id);
    assert.deepEqual([row.status, row.changedFrom], [newStatus, null]);
  });
}

test("a published concept and an offer that is made again start clean", async () => {
  const actor = await makeUser();
  const draft = await makeJob({ shift: { status: "open" }, placement: { status: "draft", changedFrom: EARLIER } });
  const day = 86_400_000;
  const published = await publishDraftsForPeriod({
    startUtc: new Date(draft.shift.startsAt.getTime() - day),
    endUtc: new Date(draft.shift.startsAt.getTime() + day),
    actorUserId: actor.id,
  });
  assert.equal(published.published, 1);
  const again = await makeJob({ shift: { status: "open" }, placement: { status: "rejected", changedFrom: EARLIER } });
  await proposePlacement(again.shift.id, again.chef.id, { proposedBy: actor.id });
  for (const { placement } of [draft, again]) {
    const row = await rowOf(placement.id);
    assert.deepEqual([row.status, row.changedFrom], ["proposed", null]);
  }
});
