/** A month runs from Dutch midnight to Dutch midnight: on the invoice, in payroll and in the reports. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { invoiceLines, invoices, payrollBatches } from "@/lib/db/schema";
import { sendInvoice } from "@/lib/domain/invoice-issue";
import { claimAanmaning, getAanmaningKandidaten } from "@/lib/domain/invoice-reminders";
import { generateInvoiceForPeriod, getUnbilledByClient } from "@/lib/domain/invoicing";
import { createPayrollBatch, getPayrollPreview, parsePayrollPeriod } from "@/lib/domain/payroll";
import { getPlatformTimeSeries } from "@/lib/domain/reporting";
import { addDaysToKey, getDutchMonthRange, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, makeUser } from "../_support/factories";
import { mails } from "../_support/preload";
import { fillCompany } from "./_company";
import { runSnapshot } from "./_snapshot";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const standAt = (t: TestContext, day: string, time: string) =>
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });

/** A client and a chef, and a way to add approved hours for a shift that starts then. */
async function worker() {
  const client = await makeClient({ address: "Kade 2", city: "Teststad" });
  const chef = await makeChef({ employmentType: "payroll" });
  const actor = await makeUser();
  const work = async (startsAt: Date) => {
    const shift = await makeShift({ clientId: client.id, startsAt, status: "completed" });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    const ids = { placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id };
    return (await makeHours({ ...ids, startedAt: startsAt })).id;
  };
  const bill = (from: string, to: string) =>
    generateInvoiceForPeriod({
      clientId: client.id,
      periodStart: new Date(from),
      periodEnd: new Date(to),
      actorUserId: actor.id,
    });
  return { client, actor, work, bill };
}

async function linesOf(res: Awaited<ReturnType<typeof generateInvoiceForPeriod>>) {
  assert.ok(res.ok && res.status === "created", JSON.stringify(res));
  return db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, res.invoiceId));
}

for (const first of ["2026-07-01", "2026-11-01", "2027-01-01"]) {
  test(`a shift just after midnight on ${first} is in the new month, once, everywhere`, async (t) => {
    const { bill, work } = await worker();
    const before = getDutchMonthRange(addDaysToKey(first, -1));
    const after = getDutchMonthRange(first);
    const late = await work(dutch(before.endKey, "23:30"));
    const early = await work(dutch(first, "00:30"));

    const payrollOf = async (month: typeof after) =>
      (await getPayrollPreview(parsePayrollPeriod(month.startKey, month.endKey)!)).included.map((h) => h.hoursId);
    assert.deepEqual(await payrollOf(before), [late]);
    assert.deepEqual(await payrollOf(after), [early]);

    const billed = async (month: typeof after) => linesOf(await bill(month.startKey, month.endKey));
    // The new month first: what it leaves behind has to be on the invoice of the old one.
    const [newLine, ...noMore] = await billed(after);
    const [oldLine, ...nothing] = await billed(before);
    assert.deepEqual([noMore, nothing], [[], []]);
    assert.deepEqual([oldLine!.shiftHoursId, newLine!.shiftHoursId], [late, early]);
    assert.equal(newLine!.shiftDate!.toISOString().slice(0, 10), first);
    assert.match(newLine!.description, / op 1 (juli|november|januari) 202[67]$/);

    for (const day of [before.endKey, first]) await runSnapshot(t, `--date=${day}`);
    const { points } = await getPlatformTimeSeries({ bucket: "month", now: dutch(first, "12:00") });
    assert.deepEqual(points.slice(-2).map((p) => [p.key, p.slots, p.filled]), [
      [before.startKey, 1, 1],
      [after.startKey, 1, 1],
    ]);
  });
}

test("a shift past midnight on New Year's Eve belongs to December", async () => {
  const { bill, work } = await worker();
  const hours = await work(dutch("2026-12-31", "18:00"));
  assert.deepEqual(await bill("2027-01-01", "2027-01-31"), { ok: true, status: "empty" });
  assert.deepEqual((await linesOf(await bill("2026-12-31", "2026-12-31"))).map((l) => l.shiftHoursId), [hours]);
});

test("the button on the list of unbilled hours bills all of them, also just after midnight", async () => {
  const { bill, work } = await worker();
  await work(dutch("2026-07-01", "00:30"));
  await work(dutch("2026-07-05", "01:00"));
  const [waiting] = await getUnbilledByClient();
  assert.deepEqual([waiting!.oldestShiftDate, waiting!.newestShiftDate], ["2026-07-01", "2026-07-05"]);
  await linesOf(await bill(waiting!.oldestShiftDate, waiting!.newestShiftDate));
  assert.deepEqual(await getUnbilledByClient(), []);
});

test("just after midnight on 1 January an invoice gets the new year in its date and its number", async (t) => {
  const { actor, bill, work } = await worker();
  await fillCompany();
  await work(dutch("2026-12-05", "10:00"));
  await work(dutch("2026-12-20", "10:00"));

  standAt(t, "2026-12-31", "23:30");
  const drafts = [await bill("2026-12-01", "2026-12-10"), await bill("2026-12-11", "2026-12-31")];
  const [old, fresh] = drafts.map((made) => (made.ok && made.status === "created" ? made.invoiceId : ""));
  const send = async (invoiceId: string) => {
    assert.ok((await sendInvoice({ invoiceId, actorUserId: actor.id, seenSentAt: null })).ok);
    return (await db.select().from(invoices).where(eq(invoices.id, invoiceId)))[0]!;
  };
  const before = await send(old!);
  t.mock.timers.setTime(dutch("2027-01-01", "00:30").getTime());
  const invoice = await send(fresh!);
  assert.deepEqual([before.number, invoice.number], ["2026-0001", "2027-0001"]);

  const day = (d: Date) => d.toISOString();
  assert.equal(day(before.issueDate), "2026-12-31T00:00:00.000Z");
  assert.equal(day(invoice.issueDate), "2027-01-01T00:00:00.000Z");
  assert.equal(day(invoice.dueDate), "2027-01-15T00:00:00.000Z");
  assert.equal(day(invoice.periodEnd), "2026-12-31T00:00:00.000Z");
  assert.match(mails[1]!.html, /11 december 2026 – 31 december 2026/);
  assert.match(mails[1]!.html, /15 januari 2027/);
});

test("a payroll batch keeps the first and last day somebody chose", async () => {
  const { actor, work } = await worker();
  await work(dutch("2026-10-31", "23:30"));
  const period = parsePayrollPeriod("2026-10-01", "2026-10-31")!;
  const made = await createPayrollBatch({ period, chosenHoursIds: [], actorUserId: actor.id });
  assert.ok(made.ok);
  const [batch] = await db.select().from(payrollBatches);
  // Midnight UTC: read in UTC and read in the Netherlands it is the same day.
  assert.equal(batch!.periodStart.toISOString(), "2026-10-01T00:00:00.000Z");
  assert.equal(batch!.periodEnd.toISOString(), "2026-10-31T00:00:00.000Z");
});

test("a reminder waits three days after the due date and then seven days, in Dutch days", async (t) => {
  const client = await makeClient();
  const dueDate = new Date("2027-03-19");
  const dates = { periodStart: dueDate, periodEnd: dueDate, issueDate: dueDate, dueDate };
  const [invoice] = await db
    .insert(invoices)
    .values({ ...dates, clientId: client.id, number: "2027-0001", status: "sent", billToName: "Hotel", totalCents: 12_100 })
    .returning();
  const due = async (at: Date) => (await getAanmaningKandidaten(at)).map((k) => k.dagenTeLaat);

  standAt(t, "2027-03-22", "00:30");
  assert.deepEqual(await due(dutch("2027-03-21", "23:30")), []);
  assert.deepEqual(await due(new Date()), [3]);
  assert.equal(await claimAanmaning(invoice!.id, dutch("2027-03-22", "09:00")), true);
  // The clock goes forward in between, so at nine o'clock a week later 167 hours have passed.
  assert.deepEqual(await due(dutch("2027-03-28", "23:30")), []);
  assert.deepEqual(await due(dutch("2027-03-29", "09:00")), [10]);
  assert.equal(await claimAanmaning(invoice!.id, dutch("2027-03-29", "09:00")), true);
  assert.equal(await claimAanmaning(invoice!.id, dutch("2027-03-29", "21:00")), false);
});
