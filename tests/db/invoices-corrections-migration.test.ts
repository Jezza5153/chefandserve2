/** Migration 0087: on a database that is already in use, and the rules it sets. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  chefAvailability,
  chefExpenseClaims,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  invoiceLines,
  invoicePayments,
  invoices,
  payrollBatches,
  payrollBatchLines,
  shiftHourCorrections,
  users,
} from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser } from "../_support/factories";
import { makeWorkedJob } from "./_hours";

useDatabase();

const TAG = "0087_invoices_corrections_agreements";
const statementsOf = (tag: string) => readFileSync(`drizzle/${tag}.sql`, "utf8").split("--> statement-breakpoint");
const steps = statementsOf(TAG);
/** The queries on top of the file: four that must find nothing, then two that are good to know. */
const [noSource, twoBatches, twoDrafts, corrections, lineGone, sharedLogin] = [
  ...readFileSync(`drizzle/${TAG}.sql`, "utf8").matchAll(/^--   (SELECT[\s\S]*?;)$/gm),
].map((m) => m[1]!.replace(/^--/gm, ""));

/* ----- a database from before, with work in it ----- */

let old: PGlite;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

before(async () => {
  old = await PGlite.create();
  const { entries } = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { tag: string }[] };
  for (const { tag } of entries.slice(0, entries.findIndex((e) => e.tag === TAG))) {
    for (const statement of statementsOf(tag)) if (statement.trim()) await old.exec(statement);
  }
  await old.exec(`
    insert into users (id, email, name, kind) values ('u', 'office@test.invalid', 'Office', 'internal');
    insert into clients (id, company_name) values ('cl', 'Hotel');
    insert into chefs (id, full_name, user_id) values ('ch', 'Chef', 'u'), ('ch2', 'Chef', 'u');
    insert into shifts (id, client_id, starts_at, ends_at, role_needed, client_rate_cents)
      values ('s', 'cl', '2026-10-12 08:00Z', '2026-10-12 16:00Z', 'sous_chef', 4500);
    insert into placements (id, shift_id, chef_id, status, chef_rate_cents) values ('p', 's', 'ch', 'completed', 2800);
    insert into chef_availability (chef_id, date, available, notes) values ('ch', '2026-10-13', false, 'vrij');
    insert into shift_hours (id, placement_id, shift_id, chef_id, client_id, started_at, ended_at, worked_minutes, chef_rate_cents, client_rate_cents, status)
      values ('${id(1)}', 'p', 's', 'ch', 'cl', '2026-10-12 08:00Z', '2026-10-12 16:00Z', 480, 2800, 4500, 'exported');
    insert into invoices (id, number, client_id, bill_to_name, period_start, period_end, issue_date, due_date, status, total_cents, sent_at)
      values ('${id(2)}', '2026-0001', 'cl', 'Hotel', '2026-09-01', '2026-09-30', '2026-10-01', '2026-10-15', 'paid', 43560, '2026-10-01 10:00Z'),
             ('${id(3)}', '2026-0002', 'cl', 'Hotel', '2026-10-01', '2026-10-31', '2026-11-01', '2026-11-15', 'draft', 12100, null),
             ('${id(4)}', '2026-0003', 'cl', 'Hotel', '2026-10-01', '2026-10-31', '2026-11-01', '2026-11-15', 'void', 12100, null);
    insert into invoice_lines (id, invoice_id, shift_hours_id, description, amount_cents)
      values ('${id(5)}', '${id(2)}', '${id(1)}', 'Uren', 36000);
    insert into chef_expense_claims (id, chef_id, category, amount_cents, sell_amount_cents, client_id, invoice_line_id, status)
      values ('${id(6)}', 'ch', 'parkeren', 1250, 1250, 'cl', '${id(5)}', 'approved'),
             ('${id(7)}', 'ch', 'ov', 900, 900, 'cl', '${id(99)}', 'approved');
    insert into chef_invoices (id, chef_id, amount_cents, status) values ('${id(8)}', 'ch', 22400, 'paid');
    insert into payroll_batches (id, period_start, period_end, status) values
      ('${id(9)}', '2026-10-01', '2026-10-31', 'exported'), ('${id(10)}', '2026-10-01', '2026-10-31', 'void');
    insert into payroll_batch_lines (batch_id, shift_hours_id, expense_claim_id, amount_cents, client_amount_cents, status) values
      ('${id(9)}', '${id(1)}', null, 22400, 36000, 'exported'),
      ('${id(9)}', null, '${id(6)}', 1250, 1250, 'exported'),
      ('${id(10)}', null, '${id(6)}', 1250, 1250, 'void');
    insert into client_shift_change_requests (shift_id, client_id, kind, reason) values ('s', 'cl', 'cancel', 'Feest gaat niet door');
  `);
});
after(() => old.close());

/** Do something with the old database and put everything back. */
async function andBack(work: () => Promise<void>) {
  await old.exec("begin");
  try {
    await work();
  } finally {
    await old.exec("rollback");
  }
}
const migrate = async (list = steps) => {
  for (const step of list) await old.exec(step);
};
const find = async (query: string) => (await old.query<Record<string, unknown>>(query)).rows;
const TABLES = [
  "invoices",
  "invoice_lines",
  "payroll_batch_lines",
  "chef_expense_claims",
  "chef_invoices",
  "placements",
  "shifts",
  "shift_hours",
  "chef_availability",
  "client_shift_change_requests",
  "chefs",
  "clients",
];
const allRows = async () => {
  const found: Record<string, Record<string, unknown>[]> = {};
  for (const table of TABLES) found[table] = await find(`select * from ${table} order by id::text`);
  return found;
};

test("old rows keep every value, new columns start empty, and only a claim lets go of a line that is gone", async () => {
  await andBack(async () => {
    for (const check of [noSource, twoBatches, twoDrafts, corrections]) assert.deepEqual(await find(check!), []);
    assert.deepEqual((await find(lineGone!)).map((r) => r.id), [id(7)]);
    assert.deepEqual((await find(sharedLogin!)).map((r) => [r.kind, r.user_id]), [["chef", "u"]]);

    const was = await allRows();
    await migrate();
    const now = await allRows();
    const added = new Map<string, unknown>();
    for (const table of TABLES) {
      assert.equal(now[table]!.length, was[table]!.length);
      now[table]!.forEach((row, i) => {
        for (const [column, value] of Object.entries(row)) {
          if (!(column in was[table]![i]!)) added.set(`${table}.${column}`, value);
          else if (table === "chef_expense_claims" && row.id === id(7) && column === "invoice_line_id") assert.equal(value, null);
          else assert.deepEqual(value, was[table]![i]![column], `${table}.${column}`);
        }
      });
    }
    const filled = [...added].filter(([, value]) => value !== null);
    assert.deepEqual(filled.sort(), [["chef_availability.source", "chef"], ["invoices.credit_frees_work", false]]);

    await migrate(); // A second run changes nothing.
    assert.deepEqual(await allRows(), now);
  });
});

test("after a stop halfway a new run finishes the work", async () => {
  const rules = `
    select conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) as fact from pg_constraint
    union all select indexdef from pg_indexes where schemaname = 'public'
    union all select table_name || '.' || column_name || is_nullable from information_schema.columns where table_schema = 'public'
    order by 1`;
  let whole: unknown;
  await andBack(async () => {
    await migrate();
    whole = await find(rules);
  });
  for (let stop = 1; stop < steps.length; stop += 8) {
    await andBack(async () => {
      await migrate(steps.slice(0, stop));
      await migrate();
      assert.deepEqual(await find(rules), whole, `stopped after step ${stop}`);
    });
  }
});

test("rows that break a new rule are found first, and stop the migration until a person has decided", async () => {
  const broken = [
    {
      check: twoDrafts!,
      make: `drop index invoices_client_period_unique;
        insert into invoices (id, number, client_id, bill_to_name, period_start, period_end, issue_date, due_date)
        values ('${id(20)}', '2026-0004', 'cl', 'Hotel', '2026-10-01', '2026-10-31', '2026-11-01', '2026-11-15')`,
      rule: "invoices_open_draft_unique",
      decide: `update invoices set status = 'void' where id = '${id(20)}'`,
    },
    {
      check: twoBatches!,
      make: `insert into payroll_batch_lines (id, batch_id, expense_claim_id, amount_cents, client_amount_cents)
        values ('${id(21)}', '${id(9)}', '${id(6)}', 1250, 1250)`,
      rule: "payroll_batch_lines_live_claim_unique",
      decide: `update payroll_batch_lines set status = 'void' where id = '${id(21)}'`,
    },
    {
      check: noSource!,
      make: `insert into payroll_batch_lines (id, batch_id, shift_hours_id, expense_claim_id, amount_cents, client_amount_cents, status)
        values ('${id(22)}', '${id(10)}', '${id(1)}', '${id(7)}', 900, 900, 'void')`,
      rule: "payroll_batch_lines_one_source",
      decide: `update payroll_batch_lines set shift_hours_id = null where id = '${id(22)}'`,
    },
  ];
  for (const { check, make, rule, decide } of broken) {
    await andBack(async () => {
      await old.exec(make);
      assert.equal((await find(check)).length, 1, rule);
      await old.exec("savepoint start");
      await assert.rejects(migrate(), (e: { constraint?: string }) => e.constraint === rule, rule);
      await old.exec("rollback to savepoint start");
      await old.exec(decide);
      assert.deepEqual(await find(check), []);
      await migrate();
    });
  }
  // A correction typed by hand does not stop it, but somebody reads it before it is paid.
  await andBack(async () => {
    await old.exec(`insert into shift_hour_corrections (original_shift_hours_id, correction_type, reason, created_by)
      values ('${id(1)}', 'time_change', 'Later klaar', 'u')`);
    assert.equal((await find(corrections!)).length, 1);
    await migrate();
  });
});

/* ----- the rules ----- */

const refused = (work: PromiseLike<unknown>, rule: string) =>
  assert.rejects(Promise.resolve(work), (e: { constraint?: string }) => {
    assert.equal(e.constraint, rule);
    return true;
  });

let count = 0;
const oct = { periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31") };
async function makeInvoice(clientId: string, v: Partial<typeof invoices.$inferInsert> = {}) {
  const day = new Date("2026-11-01");
  const [row] = await db
    .insert(invoices)
    .values({ number: `2026-${++count}`, clientId, billToName: "Hotel", ...oct, issueDate: day, dueDate: day, ...v })
    .returning();
  return row!;
}
const correct = async (originalShiftHoursId: string, createdBy?: string) =>
  (await db.insert(shiftHourCorrections).values({ originalShiftHoursId, correctionType: "time_change", reason: "Later klaar", createdBy }).returning())[0]!;
const claim = async (chefId: string, v: Partial<typeof chefExpenseClaims.$inferInsert> = {}) =>
  (await db.insert(chefExpenseClaims).values({ chefId, category: "parkeren", amountCents: 1250, status: "approved", ...v }).returning())[0]!;

test("a client has one open draft per period; an issued invoice and a credit note do not count", async () => {
  await db.execute(sql`drop index if exists invoices_client_period_unique`);
  const { client } = await makeWorkedJob();
  const first = await makeInvoice(client.id);
  await refused(makeInvoice(client.id), "invoices_open_draft_unique");
  await db.update(invoices).set({ issuedAt: new Date() }).where(eq(invoices.id, first.id));
  await makeInvoice(client.id, { creditsInvoiceId: first.id });
  await makeInvoice(client.id);
  await refused(db.delete(invoices).where(eq(invoices.id, first.id)), "invoices_credits_invoice_id_invoices_id_fk");
});

test("a correction is billed once, a line is credited once, and a line says only a known reason for no VAT", async () => {
  const { client, hours } = await makeWorkedJob();
  const invoice = await makeInvoice(client.id);
  const correction = await correct(hours.id);
  const line = (v: Partial<typeof invoiceLines.$inferInsert> = {}) =>
    db.insert(invoiceLines).values({ invoiceId: invoice.id, description: "Correctie", amountCents: 1000, kind: "other", ...v }).returning();
  const [billed] = await line({ correctionId: correction.id });
  await refused(line({ correctionId: correction.id }), "invoice_lines_live_correction_unique");
  const back = { correctionId: correction.id, creditsLineId: billed!.id, amountCents: -1000 };
  const [credit] = await line(back);
  await refused(line(back), "invoice_lines_live_credit_unique");
  await db.update(invoiceLines).set({ releasedAt: new Date() }).where(eq(invoiceLines.id, credit!.id));
  await line(back);
  await line({ vatNote: "reverse_charged", vatRateBps: 0 });
  await refused(line({ vatNote: "omdat het kan" as never }), "invoice_lines_vat_note_check");
  await refused(db.delete(shiftHourCorrections), "invoice_lines_correction_id_shift_hour_corrections_id_fk");
});

test("a payroll line pays for exactly one thing, and a claim or correction is in one live batch", async () => {
  const { chef, hours } = await makeWorkedJob();
  const { id: expenseClaimId } = await claim(chef.id);
  const { id: correctionId } = await correct(hours.id);
  const [one, two] = await db.insert(payrollBatches).values([oct, oct]).returning();
  const pay = (batchId: string, v: Partial<typeof payrollBatchLines.$inferInsert>) =>
    db.insert(payrollBatchLines).values({ batchId, amountCents: 1250, clientAmountCents: 0, ...v });
  await refused(pay(one!.id, {}), "payroll_batch_lines_one_source");
  await refused(pay(one!.id, { shiftHoursId: hours.id, expenseClaimId }), "payroll_batch_lines_one_source");
  await pay(one!.id, { expenseClaimId });
  await pay(one!.id, { correctionId });
  await refused(pay(two!.id, { expenseClaimId }), "payroll_batch_lines_live_claim_unique");
  await refused(pay(two!.id, { correctionId }), "payroll_batch_lines_live_correction_unique");
  await db.update(payrollBatchLines).set({ status: "void" }).where(eq(payrollBatchLines.batchId, one!.id));
  await pay(two!.id, { expenseClaimId });
  await pay(two!.id, { correctionId });
});

test("work stands on one invoice of a zzp chef, and each row names one piece of work", async () => {
  const { chef, hours } = await makeWorkedJob();
  const { id: expenseClaimId } = await claim(chef.id);
  const { id: correctionId } = await correct(hours.id);
  const [one, two] = await db
    .insert(chefInvoices)
    .values([{ chefId: chef.id, amountCents: 22_400 }, { chefId: chef.id, amountCents: 22_400 }])
    .returning();
  const put = (chefInvoiceId: string, v: Partial<typeof chefInvoiceItems.$inferInsert>) =>
    db.insert(chefInvoiceItems).values({ chefInvoiceId, amountCents: 100, ...v });
  await refused(put(one!.id, {}), "chef_invoice_items_one_source");
  await refused(put(one!.id, { shiftHoursId: hours.id, correctionId }), "chef_invoice_items_one_source");
  for (const [source, rule] of [
    [{ shiftHoursId: hours.id }, "chef_invoice_items_hours_unique"],
    [{ expenseClaimId }, "chef_invoice_items_claim_unique"],
    [{ correctionId }, "chef_invoice_items_correction_unique"],
  ] as const) {
    await put(one!.id, source);
    await refused(put(two!.id, source), rule);
  }
  await refused(db.delete(chefInvoices).where(eq(chefInvoices.id, one!.id)), "chef_invoice_items_chef_invoice_id_chef_invoices_id_fk");
  await refused(db.delete(chefExpenseClaims), "chef_invoice_items_expense_claim_id_chef_expense_claims_id_fk");
});

test("a payment is never nothing, and holds on to its invoice", async () => {
  const { client } = await makeWorkedJob();
  const invoice = await makeInvoice(client.id);
  const pay = (amountCents: number) => db.insert(invoicePayments).values({ invoiceId: invoice.id, amountCents, receivedOn: "2026-11-05" });
  await pay(5000);
  await pay(-5000);
  await refused(pay(0), "invoice_payments_not_zero");
  await refused(db.delete(invoices), "invoice_payments_invoice_id_invoices_id_fk");
});

test("a chef with a claim or an own invoice cannot be deleted, and nothing of it is lost", async () => {
  const [a, b] = [await makeChef(), await makeChef()];
  await claim(a.id);
  await db.insert(chefInvoices).values({ chefId: b.id, amountCents: 100 });
  await refused(db.delete(chefs).where(eq(chefs.id, a.id)), "chef_expense_claims_chef_id_chefs_id_fk");
  await refused(db.delete(chefs).where(eq(chefs.id, b.id)), "chef_invoices_chef_id_chefs_id_fk");
  assert.equal((await db.select().from(chefExpenseClaims)).length, 1);
  assert.equal((await db.select().from(chefInvoices)).length, 1);
});

test("a claim is free to bill again when its invoice line goes", async () => {
  const { client, chef } = await makeWorkedJob();
  const invoice = await makeInvoice(client.id);
  const [line] = await db.insert(invoiceLines).values({ invoiceId: invoice.id, description: "Parkeren", amountCents: 1250, kind: "expense" }).returning();
  const made = await claim(chef.id, { invoiceLineId: line!.id });
  await db.delete(invoiceLines).where(eq(invoiceLines.id, line!.id));
  const [now] = await db.select().from(chefExpenseClaims).where(eq(chefExpenseClaims.id, made.id));
  assert.equal(now!.invoiceLineId, null);
});

test("a correction stays when the login of its maker goes", async () => {
  const { hours } = await makeWorkedJob();
  const maker = await makeUser();
  await correct(hours.id, maker.id);
  await db.delete(users).where(eq(users.id, maker.id));
  assert.deepEqual((await db.select().from(shiftHourCorrections)).map((c) => c.createdBy), [null]);
});

test("a day off says who set it, and nothing else", async () => {
  const chef = await makeChef();
  const set = (day: string, source?: string) =>
    db.insert(chefAvailability).values({ chefId: chef.id, date: new Date(day), available: false, source: source as never }).returning();
  assert.equal((await set("2026-10-13"))[0]!.source, "chef");
  await set("2026-10-14", "time_off");
  await refused(set("2026-10-15", "iemand"), "chef_availability_source_check");
});
