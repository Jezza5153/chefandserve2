/**
 * Half a cent goes up in every place that adds up hours and a rate: the payroll page, the list the office
 * bills from and the two weekly mails count the same rows. What stands on an invoice, in a batch or in a
 * file already keeps its amount, also when that was rounded another way.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, test, type TestContext } from "node:test";

import { and, eq, sql } from "drizzle-orm";

import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import { GET as downloadCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
import { db } from "@/lib/db/client";
import {
  chefInvoiceItems,
  chefInvoices,
  chefs,
  clients,
  invoiceLines,
  payrollBatchLines,
  placements,
  shiftHours,
  shiftHourSurcharges,
  shifts,
} from "@/lib/db/schema";
import { openWorkOf } from "@/lib/domain/chef-invoice-check";
import { decideChefInvoice } from "@/lib/domain/chef-invoices";
import { getChefPaymentStatus } from "@/lib/domain/chef-payments";
import { approvedAmountsOf, correctApprovedHours, correctedHoursOf, currentHours, type HoursChange } from "@/lib/domain/hours-corrections";
import { getChefPatterns } from "@/lib/domain/intel";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { collectBillable, generateInvoiceForPeriod, getUnbilledByClient, voidInvoice } from "@/lib/domain/invoicing";
import { nightlyChecks } from "@/lib/domain/nightly-checks";
import { cancelPayrollBatch, createPayrollBatch, exportPayrollBatch, getPayrollPreview, parsePayrollPeriod } from "@/lib/domain/payroll";
import { env } from "@/lib/env";
import { computeChefAmountCents, formatEuro } from "@/lib/hours-labels";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, signIn } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";
import { fillCompany } from "./_company";
import { makeWorkedJob, read, textOf } from "./_hours";
import { weeklyMail } from "./_weekly-mail";

useDatabase();
stubModule("dotenv", { config: () => ({}) });

let office: { id: string };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
  await fillCompany();
});

/** Minutes × cents, divided by 60, half a cent up. In whole numbers only. */
const exact = (minutes: number, rate: number) => Number((2n * BigInt(minutes) * BigInt(rate) + 60n) / 120n);
const centsIn = (amount: string) => Number(amount.replace(/[.,]/g, ""));

/* ----- the same rows everywhere ------------------------------------------------ */

/** One shift for every number of minutes from 1 to 900. Two in three at a rate that comes to exactly half a cent, if there is one. */
async function everyMinute() {
  const [client, chef] = [await makeClient(), await makeChef({ employmentType: "payroll" })];
  const rate = (base: number, minutes: number) => {
    if (minutes % 3 === 0) return base + ((minutes / 3) % 100);
    for (let i = 0; i < 100; i++) {
      const cents = base + ((minutes * 7 + i) % 100);
      if ((minutes * cents) % 60 === 30) return cents;
    }
    return base;
  };
  const work = Array.from({ length: 900 }, (_, i) => {
    const startsAt = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000 * 0.3);
    return {
      shiftId: crypto.randomUUID(), placementId: crypto.randomUUID(), chefId: chef.id, clientId: client.id,
      startsAt, minutes: i + 1, chefRateCents: rate(2800, i + 1), clientRateCents: rate(4500, i + 1),
    };
  });
  const ends = (w: (typeof work)[number]) => new Date(w.startsAt.getTime() + w.minutes * 60_000);
  await db.insert(shifts).values(
    work.map((w) => ({ id: w.shiftId, clientId: w.clientId, startsAt: w.startsAt, endsAt: ends(w), roleNeeded: "sous_chef" as const, status: "completed" as const })),
  );
  await db.insert(placements).values(work.map((w) => ({ id: w.placementId, shiftId: w.shiftId, chefId: w.chefId, status: "completed" as const })));
  await db.insert(shiftHours).values(
    work.map((w) => ({
      placementId: w.placementId, shiftId: w.shiftId, chefId: w.chefId, clientId: w.clientId, startedAt: w.startsAt, endedAt: ends(w),
      workedMinutes: w.minutes, chefRateCents: w.chefRateCents, clientRateCents: w.clientRateCents, status: "admin_approved" as const,
    })),
  );
  return work;
}

async function payoutMail(t: TestContext) {
  process.env.MAARTEN_EMAIL = "owner@test.invalid";
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve("./payingit-sync")];
  const done = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  load("./payingit-sync");
  assert.equal(await done, 0);
  t.mock.restoreAll();
  return textOf(mails.at(-1)!.html);
}

test("every minute from 1 to 900 is the same amount on the pages, on an invoice, in a batch and in both mails", async (t) => {
  const work = await everyMinute();
  for (const side of ["chefRateCents", "clientRateCents"] as const) {
    assert.equal(new Set(work.map((w) => w[side] % 100)).size, 100, "rates that end on every cent");
    assert.ok(work.filter((w) => (w.minutes * w[side]) % 60 === 30).length > 300, "and a lot of half cents");
  }
  const wanted = (side: "chefRateCents" | "clientRateCents") => new Map(work.map((w) => [w.minutes, exact(w.minutes, w[side])]));
  const total = (amounts: Map<number, number>) => [...amounts.values()].reduce((sum, cents) => sum + cents, 0);

  // Row by row.
  const preview = (await getPayrollPreview()).included;
  assert.deepEqual(new Map(preview.map((h) => [h.approved.workedMinutes, h.chefCents]).sort((a, b) => a[0]! - b[0]!) as [number, number][]), wanted("chefRateCents"));
  assert.deepEqual(new Map(preview.map((h) => [h.approved.workedMinutes, h.clientCents]).sort((a, b) => a[0]! - b[0]!) as [number, number][]), wanted("clientRateCents"));
  const billable = await collectBillable(null, null);
  assert.deepEqual(new Map(billable.map((b) => [b.workedMinutes!, b.amountCents] as [number, number]).sort((a, b) => a[0] - b[0])), wanted("clientRateCents"));
  const [bySql] = await db.select({
    other: sql<number>`count(*) filter (where round(${shiftHours.workedMinutes} * ${shiftHours.clientRateCents} / 60.0)::int <> (2 * ${shiftHours.workedMinutes} * ${shiftHours.clientRateCents} + 60) / 120)::int`,
  }).from(shiftHours);
  assert.equal(bySql!.other, 0, "the database divides in the same way");

  // Together.
  const forClient = total(wanted("clientRateCents"));
  assert.deepEqual((await getUnbilledByClient()).map((c) => c.totalCents), [forClient]);
  assert.equal(centsIn(/Te factureren: €(-?[\d.]+,\d\d) /.exec(await weeklyMail())![1]!), forClient);
  assert.equal(centsIn(/Samen € (-?[\d.]+,\d\d) voor de chefs/.exec(await payoutMail(t))![1]!), total(wanted("chefRateCents")));

  // And what is written down.
  const [{ clientId }] = work as [(typeof work)[number]];
  const made = await createPayrollBatch({ period: parsePayrollPeriod("2026-01-01", "2026-12-31")!, chosenHoursIds: [], actorUserId: office.id });
  assert.ok(made.ok, JSON.stringify(made));
  const [inBatch] = await db.select({ cents: sql<number>`sum(${payrollBatchLines.amountCents})::int` }).from(payrollBatchLines);
  assert.equal(inBatch!.cents, total(wanted("chefRateCents")));
  const invoice = await generateInvoiceForPeriod({
    clientId, periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-12-31"), actorUserId: office.id,
  });
  assert.ok(invoice.ok && invoice.status === "created");
  assert.equal(invoice.subtotalCents, forClient);
});

test("a rate that somebody typed far too high does not stop the weekly mail", async () => {
  await makeWorkedJob({ workedMinutes: 540, clientRateCents: 4_500_000 });
  assert.deepEqual((await getUnbilledByClient()).map((c) => c.totalCents), [40_500_000]);
  assert.match(await weeklyMail(), /Te factureren: €405\.000,00 /);
});

/* ----- what is written down stays ---------------------------------------------- */

/**
 * 2:10 worked, € 30,75 for the chef and € 33,75 for the client: € 66,625 and € 73,125. Both were written
 * down with half a cent less in it, so € 66,62 and € 73,12. The surcharges can be € 3 and € 5.
 */
const [CHEF, CLIENT] = [6_662, 7_312];
async function halfCents({ surcharge }: { surcharge: boolean }) {
  const startedAt = new Date("2026-10-12T08:00:00Z");
  const job = await makeWorkedJob({
    startedAt, endedAt: new Date(startedAt.getTime() + 130 * 60_000), workedMinutes: 130, chefRateCents: 3_075, clientRateCents: 3_375,
  });
  assert.deepEqual([computeChefAmountCents(130, 3_075), computeChefAmountCents(130, 3_375)], [CHEF + 1, CLIENT + 1]);
  await db.update(chefs).set({ employmentType: "payroll" }).where(eq(chefs.id, job.chef.id));
  await db.update(clients).set({ address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid" }).where(eq(clients.id, job.client.id));
  if (surcharge) await db.insert(shiftHourSurcharges).values({
    shiftHoursId: job.hours.id, ruleCode: "evening", label: "Avondtoeslag", minutes: 60, chefPctBps: 1000, clientPctBps: 1500,
    baseChefRateCents: 3_075, baseClientRateCents: 3_375, chefAmountCents: 300, clientAmountCents: 500,
  });
  return job;
}
const period = parsePayrollPeriod("2026-10-01", "2026-10-31")!;
const draftFor = async (clientId: string) => {
  const made = await generateInvoiceForPeriod({ clientId, periodStart: period.start, periodEnd: period.end, actorUserId: office.id });
  assert.ok(made.ok && "invoiceId" in made, JSON.stringify(made));
  return made.invoiceId;
};
/** The line is from the days that half a cent could go down. */
const oneCentLess = {
  batch: (hoursId: string) =>
    db
      .update(payrollBatchLines)
      .set({ amountCents: sql`${payrollBatchLines.amountCents} - 1`, clientAmountCents: sql`${payrollBatchLines.clientAmountCents} - 1` })
      .where(eq(payrollBatchLines.shiftHoursId, hoursId)),
  invoice: (hoursId: string) =>
    db
      .update(invoiceLines)
      .set({ amountCents: sql`${invoiceLines.amountCents} - 1` })
      .where(and(eq(invoiceLines.shiftHoursId, hoursId), eq(invoiceLines.kind, "hours"))),
  chefInvoice: (hoursId: string) =>
    db.update(chefInvoiceItems).set({ amountCents: sql`${chefInvoiceItems.amountCents} - 1` }).where(eq(chefInvoiceItems.shiftHoursId, hoursId)),
};
/** In an exported batch, and on an invoice that is only a draft yet. */
async function writtenDown(extra: { surcharge: boolean }) {
  const job = await halfCents(extra);
  const batch = await createPayrollBatch({ period, chosenHoursIds: [], actorUserId: office.id });
  assert.ok(batch.ok);
  await oneCentLess.batch(job.hours.id);
  assert.ok((await exportPayrollBatch({ batchId: batch.batchId, actorUserId: office.id })).ok);
  const invoiceId = await draftFor(job.client.id);
  await oneCentLess.invoice(job.hours.id);
  return { ...job, batchId: batch.batchId, invoiceId };
}

async function correct(hoursId: string, change: Partial<HoursChange>) {
  const now = (await currentHours(hoursId))!;
  const saved = await correctApprovedHours({ ...now, ...change, hoursId, reason: "Eerder klaar", basedOn: now.lastCorrectionId, actorUserId: office.id });
  assert.ok(saved.ok, JSON.stringify(saved));
  return [saved.preview.chefDeltaCents, saved.preview.clientDeltaCents];
}
const amounts = async (hoursId: string) => {
  const now = (await currentHours(hoursId))!;
  return [now.chefCents, now.clientCents];
};
const csv = async (batchId: string) => {
  const answer = await downloadCsv(new Request("https://app.test.invalid"), { params: Promise.resolve({ id: batchId }) });
  const [header, ...rows] = (await answer.text()).replace("\uFEFF", "").trim().split("\r\n").map((line) => line.split(";"));
  return rows.map((cells) => Object.fromEntries(header!.map((name, i) => [name, cells[i]!])));
};
/** All that is on live lines for this client, and all the chef got. */
const billed = async () =>
  (await db.select().from(invoiceLines)).filter((line) => !line.releasedAt).reduce((sum, line) => sum + line.amountCents, 0);
const paid = async () => {
  const lines = (await db.select().from(payrollBatchLines)).filter((line) => line.status !== "void");
  return [...lines, ...(await db.select().from(chefInvoiceItems))].reduce((sum, line) => sum + line.amountCents, 0);
};

test("hours in a file and on an invoice show no new cent anywhere", async () => {
  const { hours, client, batchId } = await writtenDown({ surcharge: true });
  assert.deepEqual(await amounts(hours.id), [CHEF + 300, CLIENT + 500]);
  const page = read(await HoursDetailPage({ params: Promise.resolve({ id: hours.id }), searchParams: Promise.resolve({}) }));
  assert.match(page, /Chef kost € 69,62 Klant omzet € 78,12/);

  assert.deepEqual(await nightlyChecks(new Date("2026-10-20T03:00:00Z")), []);
  assert.deepEqual([(await getPayrollPreview()).included, (await getPayrollPreview()).corrections, await getUnbilledByClient()], [[], [], []]);
  const again = await generateInvoiceForPeriod({ clientId: client.id, periodStart: period.start, periodEnd: period.end, actorUserId: office.id });
  assert.equal(again.ok && again.status, "exists");

  const [line] = await csv(batchId);
  assert.deepEqual(
    [line!.chef_amount_cents, line!.client_amount_cents, line!.chef_toeslag_cents, line!.client_toeslag_cents],
    [String(CHEF + 300), String(CLIENT + 500), "300", "500"],
  );
});

test("chef and client read what was paid and billed, not a cent more", async () => {
  const { hours, chef } = await writtenDown({ surcharge: true });
  const { chefCents, clientCents, clientSurchargeCents } = (await approvedAmountsOf([hours.id])).get(hours.id)!;
  assert.deepEqual([chefCents, clientCents, clientSurchargeCents], [CHEF + 300, CLIENT + 500, 500]);
  assert.equal((await getChefPaymentStatus(chef.id)).buckets.flatMap((bucket) => bucket.lines)[0]!.amountCents, CHEF + 300);
  for (const reader of ["office", "chef"] as const) assert.equal((await getChefPatterns(chef.id, reader)).totalEarnedCents, CHEF + 300);
});

test("a correction of one side brings no cent for the other side", async (t) => {
  const { hours } = await writtenDown({ surcharge: false });
  assert.deepEqual(await correct(hours.id, { clientRateCents: 3_400 }), [0, exact(130, 3_400) - CLIENT]);
  assert.deepEqual(await correct(hours.id, { chefRateCents: 3_100 }), [exact(130, 3_100) - CHEF, 0]);

  (env as Record<string, unknown>).HOURS_CORRECTION_NOTICE_ENABLED = "true";
  t.after(() => void ((env as Record<string, unknown>).HOURS_CORRECTION_NOTICE_ENABLED = undefined));
  assert.equal((await correctedHoursOf([hours.id], "chefCents")).get(hours.id)!.chefCents, exact(130, 3_100));
  assert.equal((await correctedHoursOf([hours.id], "clientCents")).get(hours.id)!.clientCents, exact(130, 3_400));
});

test("after a correction both sides come to exactly the new hours", async () => {
  const { hours, client, invoiceId } = await writtenDown({ surcharge: true });
  assert.ok((await issueInvoice({ invoiceId, actorUserId: office.id })).ok);
  assert.deepEqual([await paid(), await billed()], [CHEF + 300, CLIENT + 500]);
  // An hour more, without surcharge: the rules are off.
  await correct(hours.id, { endedAt: new Date(hours.endedAt.getTime() + 3_600_000) });
  assert.deepEqual(await amounts(hours.id), [exact(190, 3_075), exact(190, 3_375)]);
  assert.ok((await createPayrollBatch({ period, chosenHoursIds: [], actorUserId: office.id })).ok);
  await draftFor(client.id);
  assert.deepEqual([await paid(), await billed()], [exact(190, 3_075), exact(190, 3_375)]);
  assert.deepEqual(await nightlyChecks(new Date("2026-10-20T03:00:00Z")), []);
});

test("hours on an earlier invoice of the chef keep their amount, and a correction starts from there", async () => {
  const { hours, chef } = await halfCents({ surcharge: false });
  await db.update(chefs).set({ employmentType: "zzp" }).where(eq(chefs.id, chef.id));
  const approve = async () => {
    const [sent] = await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 1, status: "submitted" }).returning();
    const items = (await openWorkOf(chef.id)).map(({ key, chefCents }) => ({ key, chefCents }));
    assert.deepEqual(await decideChefInvoice({ id: sent!.id, decidedBy: office.id, decision: "approved", vatCents: 0, items, reason: "Verrekend" }), { ok: true });
  };
  await approve();
  assert.equal(await paid(), CHEF + 1, "work that nobody paid yet is rounded up");
  await oneCentLess.chefInvoice(hours.id);
  assert.equal((await amounts(hours.id))[0], CHEF);
  assert.deepEqual(await openWorkOf(chef.id), []);

  await correct(hours.id, { endedAt: new Date(hours.endedAt.getTime() - 1_800_000) });
  await approve();
  assert.equal(await paid(), exact(100, 3_075));
});

test("a batch that is cancelled lets go of its amounts too", async () => {
  const { hours } = await halfCents({ surcharge: true });
  const batch = await createPayrollBatch({ period, chosenHoursIds: [], actorUserId: office.id });
  assert.ok(batch.ok);
  await oneCentLess.batch(hours.id);
  assert.equal((await amounts(hours.id))[0], CHEF + 300);
  assert.ok((await cancelPayrollBatch({ batchId: batch.batchId, actorUserId: office.id })).ok);
  assert.equal((await amounts(hours.id))[0], CHEF + 1 + 300);
  assert.deepEqual((await getPayrollPreview()).included.map((h) => formatEuro(h.chefCents)), [formatEuro(CHEF + 1 + 300)]);
});

test("and so does a draft invoice that is cancelled", async () => {
  const { hours, client } = await halfCents({ surcharge: true });
  const invoiceId = await draftFor(client.id);
  await oneCentLess.invoice(hours.id);
  assert.equal((await amounts(hours.id))[1], CLIENT + 500);
  assert.ok((await voidInvoice({ invoiceId, actorUserId: office.id })).ok);
  assert.equal((await amounts(hours.id))[1], CLIENT + 1 + 500);
  await draftFor(client.id);
  assert.equal(await billed(), CLIENT + 1 + 500);
  assert.deepEqual(await nightlyChecks(new Date("2026-10-20T03:00:00Z")), []);
});
