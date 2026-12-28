/** The assistant finds a shift by the words a person uses. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makeShift } from "../_support/factories";
import { actor, ask } from "./_tools";

useDatabase();

test("a shift is found by client, role and place, in the words people use", async () => {
  const office = await actor();
  const north = await makeClient({ companyName: "Hotel Noord" });
  const south = await makeClient({ companyName: "Restaurant Zuid" });
  const sous = await makeShift({ clientId: north.id, roleNeeded: "sous_chef", city: "Utrecht" });
  const cook = await makeShift({ clientId: south.id, roleNeeded: "breakfast", city: "Zeist" });
  const find = async (q: string) => (await ask<{ shifts: { id: string }[] }>("shifts.find", { query: q }, office)).data.shifts.map((s) => s.id);

  for (const q of ["noord", "Sous-chef", "sous chef", "sous_chef", "utrecht"]) assert.deepEqual(await find(q), [sous.id], q);
  for (const q of ["Restaurant Zuid", "ontbijtkok", "Zeist"]) assert.deepEqual(await find(q), [cook.id], q);
  for (const q of ["Groningen", "-"]) assert.deepEqual(await find(q), [], q);
});

test("a chef hears why hours were rejected, and only the reason the hours page shows", async () => {
  const chef = await makeChef();
  const me = await actor({ kind: "chef", entityId: chef.id });
  const notes = { clientNotes: "De pauze ontbreekt", adminNotes: "Twee uur te veel" };
  for (const status of ["client_rejected", "admin_rejected", "submitted"] as const) {
    const { client, shift, placement } = await makeJob();
    await makeHours({ clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id, status, ...notes });
  }
  const { data } = await ask<{ rejected: { reason: string }[] }>("mijn.uren", {}, me);
  assert.deepEqual(data.rejected.map((r) => r.reason).sort(), [notes.clientNotes, notes.adminNotes].sort());
  assert.equal(JSON.stringify(data).split(notes.adminNotes).length, 2, "the note stands with the rejected hours only");
});
