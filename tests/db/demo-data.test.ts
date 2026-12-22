/** Removing demo data takes the demo rows and leaves everything real. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, invoices, placements, shiftHours, shifts, users } from "@/lib/db/schema";
import { clearDemoData, DEMO_MARKER } from "@/lib/domain/demo-data";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, makeUser } from "../_support/factories";

useDatabase();

const day = new Date("2026-06-01T00:00:00Z");
const invoiceFor = (clientId: string, status: "draft" | "sent") =>
  db.insert(invoices).values({
    number: "2026-0001", clientId, status, billToName: "Demo", periodStart: day, periodEnd: day, issueDate: day, dueDate: day,
  });

async function world() {
  const job = async (notes?: string) => {
    const chef = await makeChef({ notes });
    const client = await makeClient({ notes });
    const shift = await makeShift({ clientId: client.id, notes });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    await makeHours({ shiftId: shift.id, placementId: placement.id, chefId: chef.id, clientId: client.id });
    return { chef, client, shift };
  };
  await makeUser({ seedKey: `${DEMO_MARKER}:chef` });
  return { demo: await job(DEMO_MARKER), real: await job("vaste klant") };
}
const totals = async () =>
  Promise.all([chefs, clients, shifts, placements, shiftHours, users, invoices].map((t) => db.$count(t)));

test("counting changes nothing", async () => {
  await world();
  const before = await totals();
  const res = await clearDemoData({ execute: false });
  assert.equal(res.found.shifts, 1);
  assert.equal(res.removed, false);
  assert.deepEqual(await totals(), before);
});

test("demo rows go with everything on them, a draft invoice too, and real rows stay", async () => {
  const { demo, real } = await world();
  await makeShift({ clientId: demo.client.id }); // made by hand for a demo client
  await invoiceFor(demo.client.id, "draft");
  assert.equal((await clearDemoData({ execute: true })).removed, true);
  assert.deepEqual(await totals(), [1, 1, 1, 1, 1, 0, 0]);
  assert.equal((await db.select().from(chefs).where(eq(chefs.id, real.chef.id))).length, 1);
});

test("a sent invoice or a demo chef on a real shift stops everything", async () => {
  const { demo, real } = await world();
  await invoiceFor(demo.client.id, "sent");
  await makePlacement({ shiftId: real.shift.id, chefId: demo.chef.id });
  const before = await totals();
  const res = await clearDemoData({ execute: true });
  assert.equal(res.blockers.length, 2);
  assert.equal(res.removed, false);
  assert.deepEqual(await totals(), before);
});

test("without demo data nothing happens", async () => {
  const res = await clearDemoData({ execute: true });
  assert.deepEqual(Object.values(res.found), Array(8).fill(0));
});
