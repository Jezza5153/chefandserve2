/** The nightly snapshot writes each thing on the day it was in the Netherlands. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefMetricsDaily, clientMetricsDaily, placements, shiftHours, shifts } from "@/lib/db/schema";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeClient, makeHours, makeJob, makeShift } from "../_support/factories";
import { runSnapshot } from "./_snapshot";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;

const clientDays = async (clientId: string) =>
  Object.fromEntries(
    (await db.select().from(clientMetricsDaily).where(eq(clientMetricsDaily.clientId, clientId))).map((r) => [r.snapshotDate, r]),
  );

/** A job that starts at this Dutch time, with hours approved at that one. */
async function job(day: string, time: string, approvedAt?: Date) {
  const startsAt = dutch(day, time);
  const j = await makeJob({
    shift: { startsAt, endsAt: new Date(startsAt.getTime() + 6 * 3600_000), status: "completed" },
    placement: { status: "completed" },
  });
  const hours = approvedAt
    ? await makeHours({ placementId: j.placement.id, shiftId: j.shift.id, chefId: j.chef.id, clientId: j.client.id, adminApprovedAt: approvedAt })
    : null;
  return { ...j, hours };
}

test("money approved in the first half hour of the year belongs to the new year", async (t) => {
  const { client, chef } = await job("2026-12-30", "12:00", dutch("2027-01-01", "00:30"));
  await runSnapshot(t, "--date=2026-12-31");
  assert.equal((await clientDays(client.id))["2026-12-31"], undefined);

  await runSnapshot(t, "--date=2027-01-01");
  const row = (await clientDays(client.id))["2027-01-01"]!;
  assert.equal(row.spendCents, 8 * 4500);
  const [chefRow] = await db.select().from(chefMetricsDaily).where(eq(chefMetricsDaily.chefId, chef.id));
  assert.deepEqual([chefRow!.snapshotDate, chefRow!.revenueCents, chefRow!.payCents], ["2027-01-01", 8 * 4500, 8 * 2800]);
});

test("a shift just after midnight counts on that day, also in both nights the clock changes", async (t) => {
  for (const [before, day] of [["2027-03-27", "2027-03-28"], ["2027-03-28", "2027-03-29"], ["2027-10-30", "2027-10-31"], ["2027-10-31", "2027-11-01"]] as const) {
    const { client, chef } = await job(day, "00:15");
    await runSnapshot(t, `--date=${before}`);
    await runSnapshot(t, `--date=${day}`);
    const days = await clientDays(client.id);
    assert.deepEqual(Object.keys(days), [day]);
    assert.equal(days[day]!.filledSlots, 1);
    const chefRows = await db.select().from(chefMetricsDaily).where(eq(chefMetricsDaily.chefId, chef.id));
    assert.deepEqual(chefRows.map((r) => [r.snapshotDate, r.completedShifts]), [[day, 1]]);
  }
});

test("a night shift counts on the day it starts, for the chef and for the client", async (t) => {
  const { client, chef } = await job("2026-11-13", "20:00");
  await runSnapshot(t, "--date=2026-11-13");
  await runSnapshot(t, "--date=2026-11-14");
  const chefRows = await db.select().from(chefMetricsDaily).where(eq(chefMetricsDaily.chefId, chef.id));
  assert.deepEqual(chefRows.map((r) => [r.snapshotDate, r.completedShifts]), [["2026-11-13", 1]]);
  assert.equal((await clientDays(client.id))["2026-11-13"]!.filledSlots, 1);
});

test("a cancelled shift and a request are no places to fill", async (t) => {
  const client = await makeClient();
  const startsAt = dutch("2026-11-10", "17:00");
  await makeShift({ clientId: client.id, startsAt, status: "open", headcount: 2 });
  await makeShift({ clientId: client.id, startsAt, status: "cancelled", headcount: 3 });
  await makeShift({ clientId: client.id, startsAt, status: "request", headcount: 4 });
  await runSnapshot(t, "--date=2026-11-10");
  const row = (await clientDays(client.id))["2026-11-10"]!;
  assert.deepEqual([row.shiftsCount, row.slotsCount, row.filledSlots], [1, 2, 0]);
});

test("the nightly run also corrects the days before: what was cancelled or taken back is gone", async (t) => {
  const yesterday = daysAgoISO(1);
  const j = await job(daysAgoISO(3), "10:00", dutch(yesterday, "09:00"));
  const approvedLongAgo = await job(daysAgoISO(31), "10:00", dutch(daysAgoISO(30), "09:00"));
  const reportedLater = await job(daysAgoISO(5), "10:00");
  await runSnapshot(t);
  assert.equal((await clientDays(j.client.id))[yesterday]!.spendCents, 8 * 4500);
  assert.equal((await clientDays(reportedLater.client.id))[daysAgoISO(5)]!.filledSlots, 1);
  assert.equal((await clientDays(approvedLongAgo.client.id))[daysAgoISO(30)]!.spendCents, 8 * 4500);

  await db.update(shiftHours).set({ status: "void" });
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, j.shift.id));
  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, reportedLater.placement.id));
  await runSnapshot(t);
  const days = await clientDays(j.client.id);
  assert.equal(days[yesterday]!.spendCents, 0);
  assert.equal(days[daysAgoISO(3)]!.slotsCount, 0);
  assert.equal((await clientDays(approvedLongAgo.client.id))[daysAgoISO(30)]!.spendCents, 0);
  const later = (await clientDays(reportedLater.client.id))[daysAgoISO(5)]!;
  assert.deepEqual([later.slotsCount, later.filledSlots], [1, 0]);
});
