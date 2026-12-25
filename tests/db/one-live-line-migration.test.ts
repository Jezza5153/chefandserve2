/** Migrations 0085 and 0088 on a database that is already in use. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { invoiceLines, invoices, payrollBatches, payrollBatchLines } from "@/lib/db/schema";
import { getUnbilledByClient } from "@/lib/domain/invoicing";
import { getPayrollPreview } from "@/lib/domain/payroll";

import { useDatabase } from "../_support/db";
import { makeWorkedJob } from "./_hours";

useDatabase();

const file = readFileSync("drizzle/0085_one_live_line_per_hour.sql", "utf8");
/** The two queries the comment tells a person to run first. */
const checks = [...file.matchAll(/^--   (SELECT[\s\S]*?;)$/gm)].map((m) => m[1]!.replace(/^--/gm, ""));
const migrate = async () => {
  for (const statement of file.split("--> statement-breakpoint")) await db.execute(sql.raw(statement));
};

test("old cancelled work lets go of its hours, and doubles are found first", async () => {
  await db.execute(sql`drop index invoice_lines_live_hours_unique`);
  await db.execute(sql`drop index payroll_batch_lines_live_hours_unique`);
  const { client, hours } = await makeWorkedJob();
  const day = new Date("2026-10-31");
  const made = await db
    .insert(invoices)
    .values(
      ["2026-0001", "2026-0002"].map((number, i) => ({
        number,
        clientId: client.id,
        billToName: "Hotel",
        periodStart: new Date(`2026-10-0${i + 1}`),
        periodEnd: day,
        issueDate: day,
        dueDate: day,
      })),
    )
    .returning();
  await db
    .insert(invoiceLines)
    .values(made.map((i) => ({ invoiceId: i.id, shiftHoursId: hours.id, description: "Uren", amountCents: 36_000 })));
  const batches = await db
    .insert(payrollBatches)
    .values([1, 2].map(() => ({ periodStart: day, periodEnd: day })))
    .returning();
  await db
    .insert(payrollBatchLines)
    .values(batches.map((b) => ({ batchId: b.id, shiftHoursId: hours.id, amountCents: 1, clientAmountCents: 1 })));

  assert.equal(checks.length, 2);
  assert.deepEqual([await doublesOf(0), await doublesOf(1)], [1, 1]);
  await assert.rejects(migrate(), { code: "23505" });

  // What the comment advises: cancel one of each.
  await db.update(invoices).set({ status: "void" }).where(eq(invoices.id, made[0]!.id));
  await db.update(payrollBatches).set({ status: "void" }).where(eq(payrollBatches.id, batches[0]!.id));
  assert.deepEqual([await doublesOf(0), await doublesOf(1)], [0, 0]);
  await migrate();
  await migrate(); // A second run changes nothing.

  const lines = await db.select().from(invoiceLines);
  assert.deepEqual(lines.map((l) => [l.invoiceId === made[0]!.id, l.releasedAt !== null]).sort(), [[false, false], [true, true]]);
  assert.deepEqual(await getUnbilledByClient(), []);
  assert.deepEqual((await getPayrollPreview()).included, []);
});

test("a client can get a second invoice for a period after the old rule is gone, and running that again is harmless", async () => {
  const oldRule = `create unique index invoices_client_period_unique on invoices (client_id, period_start, period_end) where status <> 'void'`;
  await db.execute(sql.raw(oldRule));
  const { client } = await makeWorkedJob();
  const day = new Date("2026-10-31");
  const invoice = (number: string) =>
    db.insert(invoices).values({
      number, status: "sent", clientId: client.id, billToName: "Hotel",
      periodStart: new Date("2026-10-01"), periodEnd: day, issueDate: day, dueDate: day,
    });
  await invoice("2026-0001");
  await assert.rejects(invoice("2026-0002"), { code: "23505" });

  const drop = sql.raw(readFileSync("drizzle/0088_invoice_period_index.sql", "utf8"));
  await db.execute(drop);
  await invoice("2026-0002");
  await db.execute(drop);
  assert.equal((await db.select().from(invoices)).length, 2);
});

async function doublesOf(check: number) {
  return (await db.execute(sql.raw(checks[check]!))).rows.length;
}
