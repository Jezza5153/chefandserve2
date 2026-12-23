/** Old, deleted chefs and clients are cleaned up, but never the ones the books still point to. */
import "./_storage";

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { eq, isNotNull, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  auditLog,
  betaalbatches,
  betaalbatchRegels,
  chefDocuments,
  chefExpenseClaims,
  chefInvoices,
  chefs,
  clients,
  invoices,
  placements,
  ratings,
  retentionPolicies,
  shiftHourCorrections,
} from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift } from "../_support/factories";
import { stubModule } from "../_support/preload";

useDatabase();
stubModule("dotenv", { config: () => ({}) });
/** Files that were thrown away. */
const thrown: string[] = [];
stubModule(join(process.cwd(), "workers/_r2"), { workerR2Configured: () => true, deleteR2Object: async (key: string) => void thrown.push(key) });

/** Run the worker once, the way the scheduler does. */
async function clean(t: TestContext, dryRun = "false"): Promise<void> {
  Object.assign(process.env, { RETENTION_ENABLED: "true", RETENTION_DRY_RUN: dryRun });
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve("./retention")];
  try {
    const code = await new Promise<number>((resolve) => {
      t.mock.method(process, "exit", ((c: number) => (resolve(c), new Promise(() => {}))) as never);
      load("./retention");
    });
    assert.equal(code, 0);
  } finally {
    t.mock.restoreAll();
    delete process.env.RETENTION_ENABLED;
    delete process.env.RETENTION_DRY_RUN;
  }
}

const deletedAt = new Date("2015-01-01T12:00:00Z");
const day = new Date("2014-12-01");
/** A chef who left ten years ago, with a paper. */
async function oldChef(fullName: string) {
  const chef = await makeChef({ fullName, deletedAt });
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "cv", filename: "cv.pdf", r2Key: `chefs/${fullName}/cv.pdf` });
  return chef.id;
}
const oldClient = async (companyName: string) => (await makeClient({ companyName, deletedAt })).id;
const policies = () =>
  db.insert(retentionPolicies).values(["chefs", "clients"].map((entityType) => ({ entityType, retentionPeriod: "7 years", legalBasis: "x" })));

async function worked(chefId: string, clientId: string) {
  const shift = await makeShift({ clientId, startsAt: day });
  const placement = await makePlacement({ chefId, shiftId: shift.id, status: "completed" });
  return { shift, placement, hours: await makeHours({ chefId, clientId, shiftId: shift.id, placementId: placement.id, startedAt: day }) };
}

/** What each table that refuses a delete looks like when it holds on to a chef or a client. */
const holdsChef: Record<string, (chefId: string) => Promise<unknown>> = {
  shift_hours: async (chefId) => worked(chefId, (await makeClient()).id),
  placements: async (chefId) => makePlacement({ chefId, shiftId: (await makeShift({ clientId: (await makeClient()).id })).id }),
  ratings: async (chefId) => db.insert(ratings).values({ chefId, stars: 5, source: "internal" }),
  chef_expense_claims: async (chefId) => db.insert(chefExpenseClaims).values({ chefId, category: "ov", amountCents: 900, receiptR2Key: `chefs/${chefId}/bon.jpg` }),
  chef_invoices: async (chefId) => db.insert(chefInvoices).values({ chefId, amountCents: 900 }),
  betaalbatch_regels: async (chefId) => {
    const [batch] = await db.insert(betaalbatches).values({ nummer: "BET-1", uitvoerDatum: "2014-12-01" }).returning();
    await db.insert(betaalbatchRegels).values({ batchId: batch!.id, chefId, bedragCents: 1, omschrijving: "x", naamSnapshot: "x", ibanEncrypted: "x" });
  },
};
const holdsClient: Record<string, (clientId: string) => Promise<unknown>> = {
  shift_hours: async (clientId) => worked((await makeChef()).id, clientId),
  invoices: async (clientId) =>
    db.insert(invoices).values({ number: "2014-0001", clientId, billToName: "x", periodStart: day, periodEnd: day, issueDate: day, dueDate: day }),
  ratings: async (clientId) => db.insert(ratings).values({ clientId, chefId: (await makeChef()).id, stars: 5 }),
};

test("a chef or client with books stays, with all files, and the clean-up reaches the end", async (t) => {
  await policies();
  thrown.length = 0;
  for (const [table, make] of Object.entries(holdsChef)) await make(await oldChef(table));
  for (const [table, make] of Object.entries(holdsClient)) await make(await oldClient(table));
  await db.insert(chefExpenseClaims).values({ chefId: (await makeChef()).id, clientId: await oldClient("claim"), category: "ov", amountCents: 900 });
  await oldChef("nobody");
  await oldClient("nobody");

  await clean(t, "true");
  assert.deepEqual(thrown, [], "a trial throws nothing away");
  await clean(t);

  assert.deepEqual(thrown, ["chefs/nobody/cv.pdf"]);
  const chefsLeft = await db.select({ name: chefs.fullName }).from(chefs).where(isNotNull(chefs.deletedAt));
  assert.deepEqual(chefsLeft.map((c) => c.name).sort(), Object.keys(holdsChef).sort());
  const clientsLeft = await db.select({ name: clients.companyName }).from(clients).where(isNotNull(clients.deletedAt));
  assert.deepEqual(clientsLeft.map((c) => c.name).sort(), [...Object.keys(holdsClient), "claim"].sort());
  const purged = await db.select().from(auditLog).where(eq(auditLog.action, "retention.purge_executed"));
  assert.deepEqual(purged.map((r) => r.resource).sort(), ["chefs", "clients"]);
});

test("the clean-up knows every table that refuses to let a chef or client go", async () => {
  const refusing = async (table: string) => {
    const { rows } = await db.execute(sql`
      select distinct conrelid::regclass::text as name from pg_constraint
      where contype = 'f' and confdeltype in ('r', 'a') and confrelid = ${table}::regclass order by 1`);
    return rows.map((r) => String(r.name));
  };
  assert.deepEqual(await refusing("chefs"), Object.keys(holdsChef).sort());
  assert.deepEqual(await refusing("clients"), Object.keys(holdsClient).sort());
});

test("a correction holds on to the hours, and those to the chef and the client", async (t) => {
  await policies();
  const { hours } = await worked(await oldChef("corrected"), await oldClient("corrected"));
  await db.insert(shiftHourCorrections).values({ originalShiftHoursId: hours.id, correctionType: "time_change", reason: "Later klaar" });
  await clean(t);
  assert.deepEqual([(await db.select().from(chefs)).length, (await db.select().from(clients)).length, (await db.select().from(placements)).length], [1, 1, 1]);
});
