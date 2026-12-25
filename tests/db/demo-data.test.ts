/** Removing demo data takes the demo rows and leaves everything real. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  aiFacts,
  chefExpenseClaims,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  clients,
  dossierNotes,
  invoiceLines,
  invoicePayments,
  invoices,
  officeReminders,
  payrollBatches,
  payrollBatchLines,
  placements,
  shiftHourCorrections,
  shiftHours,
  shifts,
  users,
} from "@/lib/db/schema";
import { clearDemoData, DEMO_MARKER } from "@/lib/domain/demo-data";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, makeUser } from "../_support/factories";

useDatabase();

const day = new Date("2026-06-01T00:00:00Z");
const invoiceFor = async (clientId: string, status: "draft" | "sent", number = "2026-0001") => {
  const [invoice] = await db
    .insert(invoices)
    .values({ number, clientId, status, billToName: "Demo", periodStart: day, periodEnd: day, issueDate: day, dueDate: day })
    .returning();
  return invoice!;
};

async function world() {
  const job = async (notes?: string) => {
    const chef = await makeChef({ notes });
    const client = await makeClient({ notes });
    const shift = await makeShift({ clientId: client.id, notes });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    const hours = await makeHours({ shiftId: shift.id, placementId: placement.id, chefId: chef.id, clientId: client.id });
    return { chef, client, shift, hours };
  };
  await makeUser({ seedKey: `${DEMO_MARKER}:chef` });
  return { demo: await job(DEMO_MARKER), real: await job("vaste klant") };
}
/** A corrected job of a zzp chef: the correction, a claim, and the invoice that asks money for it. */
async function money({ chef, hours }: Awaited<ReturnType<typeof world>>["demo"]) {
  const [correction] = await db
    .insert(shiftHourCorrections)
    .values({ originalShiftHoursId: hours.id, correctionType: "time_change", reason: "Later klaar" })
    .returning();
  const [claim] = await db.insert(chefExpenseClaims).values({ chefId: chef.id, category: "ov", amountCents: 900, status: "approved" }).returning();
  const [bill] = await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 900, status: "submitted" }).returning();
  await db.insert(chefInvoiceItems).values([
    { chefInvoiceId: bill!.id, amountCents: 1, shiftHoursId: hours.id },
    { chefInvoiceId: bill!.id, amountCents: 1, expenseClaimId: claim!.id },
    { chefInvoiceId: bill!.id, amountCents: 1, correctionId: correction!.id },
  ]);
  return { correction: correction!, claim: claim!, bill: bill! };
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

test("notes, facts and reminders of demo people are counted and go too, and real ones stay", async () => {
  const { demo, real } = await world();
  const login = (await db.select().from(users))[0]!;
  const planner = await makeUser();
  const fact = { kind: "fact", status: "active", source: "office", decidedAt: day } as const;
  await db.insert(dossierNotes).values([
    { chefId: demo.chef.id, body: "demo" }, { clientId: demo.client.id, body: "demo" }, { chefId: real.chef.id, body: "echt" },
  ]);
  await db.insert(aiFacts).values([
    { ...fact, statement: "demo", statementNorm: "demo", clientId: demo.client.id },
    { ...fact, statement: "demo", statementNorm: "demo", kind: "preference", personalTo: login.id },
    { ...fact, statement: "echt", statementNorm: "echt", clientId: real.client.id },
  ]);
  await db.insert(officeReminders).values([{ userId: login.id, body: "demo" }, { userId: planner.id, body: "echt" }]);
  const res = await clearDemoData({ execute: true });
  assert.deepEqual([res.removed, res.found.notes, res.found.facts, res.found.reminders], [true, 2, 2, 1]);
  assert.deepEqual((await db.select().from(dossierNotes)).map((n) => n.body), ["echt"]);
  assert.deepEqual((await db.select().from(aiFacts)).map((f) => f.statement), ["echt"]);
  assert.deepEqual((await db.select().from(officeReminders)).map((r) => r.body), ["echt"]);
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

test("claims, corrections and own invoices of a demo chef go too, and those of a real chef stay", async () => {
  const { demo, real } = await world();
  await money(demo);
  const kept = await money(real);
  const res = await clearDemoData({ execute: true });
  assert.deepEqual([res.blockers, res.removed, res.found.claims, res.found["invoices of chefs"]], [[], true, 1, 1]);
  assert.deepEqual((await db.select().from(chefExpenseClaims)).map((c) => c.id), [kept.claim.id]);
  assert.deepEqual((await db.select().from(chefInvoices)).map((c) => c.id), [kept.bill.id]);
  assert.deepEqual((await db.select().from(shiftHourCorrections)).map((c) => c.id), [kept.correction.id]);
  assert.equal((await db.select().from(chefInvoiceItems)).length, 3);
});

test("money that moved stops everything, and says what it is about", async () => {
  const { demo, real } = await world();
  const { claim, correction, bill } = await money(demo);
  const other = await money(real);
  await db.update(chefInvoiceItems).set({ chefInvoiceId: other.bill.id }).where(eq(chefInvoiceItems.chefInvoiceId, bill.id));
  await db.update(chefInvoices).set({ status: "paid" }).where(eq(chefInvoices.id, bill.id));
  await db.update(chefExpenseClaims).set({ settledOutsideAt: day }).where(eq(chefExpenseClaims.id, claim.id));
  const [batch] = await db.insert(payrollBatches).values({ periodStart: day, periodEnd: day }).returning();
  const line = { batchId: batch!.id, amountCents: 1, clientAmountCents: 1 };
  await db.insert(payrollBatchLines).values([{ ...line, expenseClaimId: claim.id }, { ...line, correctionId: correction.id }]);
  const theirs = await invoiceFor(real.client.id, "draft");
  await db.insert(invoiceLines).values({ invoiceId: theirs.id, correctionId: correction.id, description: "Correctie", amountCents: 1, kind: "other" });
  const mine = await invoiceFor(demo.client.id, "draft", "2026-0002");
  await db.insert(invoicePayments).values({ invoiceId: mine.id, amountCents: 1, receivedOn: "2026-06-01" });
  await db.update(invoices).set({ issuedAt: day }).where(eq(invoices.id, mine.id));
  const before = await totals();

  const res = await clearDemoData({ execute: true });
  assert.equal(res.removed, false);
  assert.deepEqual(res.blockers, [
    "1 × invoices of a demo client were issued or sent. The number must stay, so decide about them by hand.",
    "1 × a payment is noted on an invoice of a demo client.",
    "1 × a correction of demo hours is on an invoice of a real client.",
    "2 × demo hours, claims or corrections are in a payroll batch.",
    "1 × invoices of demo chefs are marked as paid.",
    "1 × claims of demo chefs are marked as paid by hand.",
    "3 × demo hours, claims or corrections are on the invoice of a real chef.",
  ]);
  assert.deepEqual(await totals(), before);
});

test("without demo data nothing happens", async () => {
  const res = await clearDemoData({ execute: true });
  assert.deepEqual(Object.values(res.found), Array(13).fill(0));
});
