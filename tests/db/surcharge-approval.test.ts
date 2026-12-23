/** A surcharge is worked out once, when the hours are approved. After that everybody reads what was stored. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import { createBatchAction } from "@/app/(admin)/admin/business/payroll/actions";
import { GET as downloadCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
import PayrollPage from "@/app/(admin)/admin/business/payroll/page";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefs,
  externalRefs,
  notifications,
  payrollBatches,
  payrollBatchLines,
  shiftHours,
  shiftHourSurcharges,
  surchargeRules,
} from "@/lib/db/schema";
import { getChefPaymentStatus, getChefVacationEstimate } from "@/lib/domain/chef-payments";
import { approveHoursRow } from "@/lib/domain/hours";
import { OLD_SYSTEM } from "@/lib/domain/old-system-match";
import { getPayrollPreview } from "@/lib/domain/payroll";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeHours, makeJob, redirectOf, signIn } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";
import { form, read, textOf } from "./_hours";

useDatabase();
stubModule("dotenv", { config: () => ({}) });

let office: { id: string };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
});

const at = (day: string, time: string) => parseDutchDateTime(day, time)!;

type Rule = typeof surchargeRules.$inferInsert;
const night: Rule = {
  code: "night", label: "Nachttoeslag", kind: "time_window", startMinuteOfDay: 0, endMinuteOfDay: 360,
  clientPctBps: 5000, chefPctBps: 5000, enabled: true,
};
const rush: Rule = {
  code: "rush", label: "Spoedtoeslag", kind: "spoed", leadTimeHours: 24, clientPctBps: 1000, chefPctBps: 1000, enabled: true,
};
const rules = (...list: Rule[]) => db.insert(surchargeRules).values(list);

/**
 * Signed hours from 18:00 to 02:00 with half an hour break: 7:30 paid, 210 euro for the chef and
 * 337.50 euro for the client. The night rule adds 113 minutes: 26.37 and 42.38 euro.
 */
async function signedNight(bookedAt = at("2026-07-01", "09:00")) {
  const times = { startsAt: at("2026-07-28", "18:00"), endsAt: at("2026-07-29", "02:00") };
  const job = await makeJob({ shift: { ...times, createdAt: bookedAt }, placement: { status: "completed" } });
  const hours = await makeHours({
    placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id,
    startedAt: times.startsAt, endedAt: times.endsAt, breakMinutes: 30, workedMinutes: 450, status: "client_signed",
  });
  return { ...job, hours };
}
const approve = async (hoursId: string) => approveHoursRow({ hoursId, approverUserId: office.id });
const stored = async (hoursId: string) =>
  (await db.select().from(shiftHourSurcharges).where(eq(shiftHourSurcharges.shiftHoursId, hoursId))).map((s) => [
    s.ruleCode, s.minutes, s.clientAmountCents, s.chefAmountCents,
  ]);

const july = { periodStart: "2026-07-01", periodEnd: "2026-07-31" };
const payrollPage = async () =>
  read(await PayrollPage({ searchParams: Promise.resolve({ van: july.periodStart, tot: july.periodEnd }) }));
async function csvOf(batchId: string) {
  const answer = await downloadCsv(new Request("https://app.test.invalid"), { params: Promise.resolve({ id: batchId }) });
  const [header, ...rows] = (await answer.text()).replace("\uFEFF", "").trim().split("\r\n").map((line) => line.split(";"));
  return { header: header!, rows: rows.map((cells) => Object.fromEntries(header!.map((name, i) => [name, cells[i]]))) };
}
async function payoutMail(t: TestContext) {
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve("./payingit-sync")];
  mails.length = 0;
  const done = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  load("./payingit-sync");
  assert.equal(await done, 0);
  t.mock.restoreAll();
  return textOf(mails[0]!.html);
}

test("the same stored amount is in the mails, the payroll batch and its file, and on the page of the chef", async (t) => {
  await rules(night);
  const { hours, chef } = await signedNight();
  assert.deepEqual(await approve(hours.id), { ok: true });
  assert.deepEqual(await stored(hours.id), [["night", 113, 4238, 2637]]);

  const [toChef, toClient] = mails.map((m) => textOf(m.html));
  assert.match(toChef!, /Uren €210,00 Toeslag €26,37 \(Nachttoeslag\) Vergoeding €236,37/);
  assert.match(toClient!, /Bedrag excl\. btw €337,50 Toeslag excl\. btw €42,38 \(Nachttoeslag\) Samen excl\. btw €379,88/);
  assert.doesNotMatch(toClient!, /26,37|236,37|210,00/);

  const { buckets } = await getChefPaymentStatus(chef.id);
  assert.deepEqual(buckets.map((b) => [b.stage, b.amountCents]), [["approved", 23_637]]);

  const [waiting] = (await getPayrollPreview()).included;
  assert.deepEqual([waiting!.chefCents, waiting!.clientCents], [23_637, 37_988]);
  const page = await payrollPage();
  assert.match(page, /Gaat mee: 1 dienst, € 236,37 voor de chefs, waarvan € 26,37 toeslag/);
  assert.match(page, /Op de factuur komt de toeslag nog niet vanzelf/);
  assert.match(await payoutMail(t), /Samen € 236,37 voor de chefs, waarvan € 26,37 toeslag\./);

  assert.match(await redirectOf(createBatchAction(form(july))), /ok=created/);
  const [batch] = await db.select().from(payrollBatches);
  assert.deepEqual([batch!.totalChefCostCents, batch!.totalClientRevenueCents, batch!.totalMarginCents], [23_637, 37_988, 14_351]);
  const { header, rows } = await csvOf(batch!.id);
  assert.deepEqual(header.slice(-5), ["regel_soort", "omschrijving", "chef_toeslag_cents", "client_toeslag_cents", "toeslagen"]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.chef_amount_cents, "23637");
  assert.equal(rows[0]!.client_amount_cents, "37988");
  assert.equal(rows[0]!.chef_toeslag_cents, "2637");
  assert.equal(rows[0]!.client_toeslag_cents, "4238");
  assert.equal(rows[0]!.toeslagen, '"Nachttoeslag, 113 min, chef 50%, klant 50%"');
});

test("changing or removing a rule changes nothing about hours that are approved", async () => {
  await rules(night);
  const { hours } = await signedNight();
  await approve(hours.id);
  await db.update(surchargeRules).set({ clientPctBps: 10_000, chefPctBps: 10_000, label: "Anders" });
  assert.equal((await getPayrollPreview()).included[0]!.chefCents, 23_637);
  await db.delete(surchargeRules);
  assert.deepEqual(await stored(hours.id), [["night", 113, 4238, 2637]]);
  assert.equal((await getPayrollPreview()).included[0]!.chefCents, 23_637);

  assert.deepEqual(await approve(hours.id), { ok: false, reason: "stale" });
  assert.equal((await stored(hours.id)).length, 1);
});

test("three people who approve the same hours at once store one surcharge and send one set of mails", async () => {
  await rules(night);
  const { hours } = await signedNight();
  const answers = await Promise.all([approve(hours.id), approve(hours.id), approve(hours.id)]);
  assert.deepEqual(answers.map((a) => a.ok).sort(), [false, false, true]);
  assert.equal((await stored(hours.id)).length, 1);
  assert.equal(mails.filter((m) => /^Uren goedgekeurd/.test(m.subject)).length, 1);
  assert.equal(mails.filter((m) => /^Uren afgerond/.test(m.subject)).length, 1);
});

test("the office reads the surcharge of the client also for a chef with an own invoice", async () => {
  await rules(night);
  const { hours, chef } = await signedNight();
  await db.update(chefs).set({ employmentType: "zzp" }).where(eq(chefs.id, chef.id));
  await approve(hours.id);
  assert.match(await payrollPage(), /Gaat mee: 0 diensten.*zzp-chefs.* € 236,37, waarvan € 26,37 toeslag · toeslag klant € 42,38/);
  assert.match(await redirectOf(createBatchAction(form(july))), /error=no-rows/);
});

test("hours are not approved when their surcharge cannot be stored", async () => {
  await rules(night);
  const { hours } = await signedNight();
  await db.execute(sql`alter table shift_hour_surcharges add constraint no_store check (minutes < 0)`);
  try {
    await assert.rejects(approve(hours.id));
  } finally {
    await db.execute(sql`alter table shift_hour_surcharges drop constraint no_store`);
  }
  const [row] = await db.select().from(shiftHours).where(eq(shiftHours.id, hours.id));
  assert.equal(row!.status, "client_signed");
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(notifications)).length, 0);
  assert.equal((await db.select().from(auditLog).where(eq(auditLog.resourceId, hours.id))).length, 0);

  assert.deepEqual(await approve(hours.id), { ok: true });
  assert.equal((await stored(hours.id)).length, 1);
});

test("a rule for one side stays out of the mail of the other", async () => {
  await rules({ ...night, clientPctBps: 0 });
  const { hours } = await signedNight();
  await approve(hours.id);
  const [toChef, toClient] = mails.map((m) => textOf(m.html));
  assert.match(toChef!, /Vergoeding €236,37/);
  assert.match(toClient!, /Bedrag excl\. btw €337,50/);
  assert.doesNotMatch(toClient!, /[Tt]oeslag|Samen/);
});

test("short notice counts to the minute, and never for a shift taken over from the old system", async () => {
  await rules(rush);
  // Booked 23 hours and 40 minutes before the start.
  const late = await signedNight(at("2026-07-27", "18:20"));
  await approve(late.hours.id);
  assert.deepEqual((await stored(late.hours.id)).map(([code]) => code), ["rush"]);

  const intime = await signedNight(at("2026-07-27", "18:00"));
  await approve(intime.hours.id);
  assert.deepEqual(await stored(intime.hours.id), []);

  const takenOver = await signedNight(at("2026-07-28", "17:00"));
  await db.insert(externalRefs).values({
    provider: OLD_SYSTEM, entityType: "shift", entityId: takenOver.shift.id, externalId: "1001",
  });
  await approve(takenOver.hours.id);
  assert.deepEqual(await stored(takenOver.hours.id), []);
});

test("without a rule that is on, every amount is hours times rate", async (t) => {
  await rules({ ...night, enabled: false });
  const { hours, chef } = await signedNight();
  await approve(hours.id);
  assert.deepEqual(await stored(hours.id), []);

  const [toChef, toClient] = mails.map((m) => textOf(m.html));
  assert.match(toChef!, /Vergoeding €210,00/);
  assert.match(toClient!, /Bedrag excl\. btw €337,50/);
  const { buckets } = await getChefPaymentStatus(chef.id);
  assert.deepEqual(buckets.map((b) => [b.stage, b.amountCents]), [["approved", 21_000]]);
  const page = await payrollPage();
  assert.match(page, /Gaat mee: 1 dienst, € 210,00 voor de chefs/);
  const mail = await payoutMail(t);
  assert.match(mail, /Samen € 210,00 voor de chefs\./);
  for (const text of [toChef!, toClient!, page, mail]) assert.doesNotMatch(text, /[Tt]oeslag/);

  await redirectOf(createBatchAction(form(july)));
  const [batch] = await db.select().from(payrollBatches);
  const [row] = (await csvOf(batch!.id)).rows;
  assert.deepEqual(
    [row!.chef_amount_cents, row!.client_amount_cents, row!.chef_toeslag_cents, row!.client_toeslag_cents, row!.toeslagen],
    ["21000", "33750", "0", "0", ""],
  );
});

test("a batch made without surcharges keeps its amounts, and its file claims no surcharge", async () => {
  await rules(night);
  const { hours } = await signedNight();
  await approve(hours.id);
  const day = at("2026-07-31", "00:00");
  const [batch] = await db
    .insert(payrollBatches)
    .values({ periodStart: day, periodEnd: day, status: "exported", totalChefCostCents: 21_000 })
    .returning();
  await db.insert(payrollBatchLines).values({
    batchId: batch!.id, shiftHoursId: hours.id, amountCents: 21_000, clientAmountCents: 33_750, status: "exported",
  });
  const [row] = (await csvOf(batch!.id)).rows;
  assert.deepEqual(
    [row!.chef_amount_cents, row!.client_amount_cents, row!.chef_toeslag_cents, row!.client_toeslag_cents, row!.toeslagen],
    ["21000", "33750", "0", "0", ""],
  );
});

test("the estimate of holiday pay stays on hours times rate", async () => {
  await rules(night);
  const { hours, chef } = await signedNight();
  await approve(hours.id);
  assert.equal((await stored(hours.id)).length, 1);
  assert.equal((await getChefVacationEstimate(chef.id)).basisCents, 21_000);
});
