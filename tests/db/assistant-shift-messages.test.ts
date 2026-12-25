/** The assistant about one shift: who may ask what it earns, and what it says when a message was sent already. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { executeTool } from "@/lib/ai/runtime/execute";
import { db } from "@/lib/db/client";
import { placementComments } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeJob } from "../_support/factories";
import { actor, ask, refusal, tools } from "./_tools";

useDatabase();

test("what a shift earns is only for somebody who may open the page of that shift", async () => {
  const { shift } = await makeJob({ shift: { clientRateCents: 5000, chefRateCents: 3000 } });
  const owner = await actor();
  assert.match((await ask("shifts.margin", { shiftId: shift.id }, owner)).summary, /marge €/);

  const effectivePerms = new Set([...owner.actor.effectivePerms].filter((right) => right !== "shifts.write"));
  assert.ok(effectivePerms.has("shifts.read"));
  const reader = { ...owner, actor: { ...owner.actor, effectivePerms } };
  const result = await executeTool(tools.get("shifts.margin")!, { shiftId: shift.id }, reader, { auditSink: async () => {}, confirmSecret: "test-secret" });
  assert.equal(result.status, "denied", JSON.stringify(result));
});

test("the same message twice within two minutes is sent once, and the assistant says so", async () => {
  const { placement } = await makeJob();
  const owner = await actor();
  const note = { placementId: placement.id, body: "De chef komt via de achterdeur.", visibility: "client_visible" };
  await ask("placements.reply", note, owner);
  const why = await refusal("placements.reply", note, owner);
  assert.match(why, /minder dan twee minuten geleden al geplaatst/);
  assert.match(why, /niet nog een keer verstuurd/);
  assert.equal((await db.select().from(placementComments)).length, 1);
});

test("the assistant knows that the days of a chef come from the office and from time off too, and where to change one", () => {
  const { description } = tools.get("chefs.availability")!;
  assert.match(description, /kantoor/);
  assert.match(description, /goedgekeurd/);
  assert.match(description, /chefs\.set_availability/);
});
