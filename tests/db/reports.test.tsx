/** The figures on the report screens: whole Dutch days, and what the label says. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import DashboardPage from "@/app/(admin)/admin/business/page";
import InsightsPage from "@/app/(admin)/admin/business/insights/page";
import ReportingPage from "@/app/(admin)/admin/business/reporting/page";
import { db } from "@/lib/db/client";
import {
  chefEvents,
  chefMetricsDaily,
  clientMetricsDaily,
  legacyOpsMonths,
  placements,
  shiftHours,
  shiftHourSurcharges,
} from "@/lib/db/schema";
import { getClientHealth, getClientHealthVerdicts, getClientSummary } from "@/lib/domain/client-history";
import { getForecast } from "@/lib/domain/forecast";
import { getKpiBaselines } from "@/lib/domain/kpi-baselines";
import { getLeaderboards } from "@/lib/domain/leaderboards";
import { daysAgoISO, periodDelta, windowSum } from "@/lib/domain/metrics-history";
import { countNoShows, getPlatformRollups } from "@/lib/domain/platform-rollups";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import {
  detectSwing,
  getActivityKpis,
  getPlatformTimeSeries,
  getUnapprovedHours,
} from "@/lib/domain/reporting";
import { addDaysToKey, getAmsterdamWeekRange, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { show, words } from "./_chef-portal";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, signIn } from "../_support/factories";
import { runSnapshot } from "./_snapshot";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const shown = (node: unknown) =>
  renderToStaticMarkup(node as never).replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

/** One euro of revenue on every day from `first` up to and including `last`. */
async function euroADay(first: string, last: string) {
  const chef = await makeChef();
  const client = await makeClient();
  for (let day = first; day <= last; day = addDaysToKey(day, 1)) {
    await db.insert(chefMetricsDaily).values({ chefId: chef.id, snapshotDate: day, revenueCents: 100, payCents: 60, marginCents: 40 });
    await db.insert(clientMetricsDaily).values({ clientId: client.id, snapshotDate: day, spendCents: 100, chefPayCents: 60, marginCents: 40 });
  }
}

/** A placement that ended with nobody there, reported the way the office does. */
async function noShow(startsAt: Date) {
  const job = await makeJob({ shift: { startsAt, endsAt: new Date(startsAt.getTime() + 6 * 3600_000) }, placement: { status: "cancelled" } });
  await db.insert(chefEvents).values({
    chefId: job.chef.id,
    eventType: "shift_cancelled_by_chef",
    entityType: "placement",
    entityId: job.placement.id,
    payload: { reason: "no_show" },
  });
  return job;
}

/* ----- whole Dutch days ---------------------------------------------------- */

test("around New Year: seven and thirty days run on, the year starts again", async () => {
  await euroADay("2026-11-01", "2027-01-03");
  const euros = async (now: Date) => {
    const r = await getPlatformRollups(now);
    return [r.week, r.month, r.ytd].map((w) => w.revenueCents / 100);
  };
  // The day itself is not over yet: on 31 December the year has the days up to the 30th.
  assert.deepEqual(await euros(dutch("2026-12-31", "23:55")), [7, 30, 60]);
  assert.deepEqual(await euros(dutch("2027-01-01", "00:05")), [7, 30, 0]);
  assert.deepEqual(await euros(dutch("2027-01-04", "09:00")), [7, 30, 3]);
});

test("a comparison has as many days on both sides, whatever the time of day", async () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ snapshotDate: addDaysToKey("2027-02-15", i), n: 1 }));
  // The night after each clock change included; a snapshot of today never exists yet.
  for (const now of [dutch("2027-03-28", "00:10"), dutch("2027-03-28", "23:50"), dutch("2027-03-29", "00:10"), dutch("2027-04-05", "12:00")]) {
    const known = rows.filter((r) => r.snapshotDate < daysAgoISO(0, now));
    const { thisPeriod, prevPeriod } = periodDelta(known, (r) => r.n, now);
    assert.deepEqual([thisPeriod, prevPeriod], [7, 7]);
    assert.equal(windowSum(known, (r) => r.n, 30, now), 30);
  }
  assert.equal(daysAgoISO(0, dutch("2027-01-01", "00:05")), "2027-01-01");
});

test("the week over New Year is one week, and the running week or month is marked", async () => {
  await euroADay("2026-12-01", "2027-01-05");
  const weeks = (await getPlatformTimeSeries({ bucket: "week", now: dutch("2027-01-06", "00:30") })).points;
  assert.deepEqual(
    weeks.slice(-3).map((p) => [p.key, p.label, p.revenueCents / 100, p.partial]),
    [
      ["2026-12-21", "wk 52", 7, false],
      ["2026-12-28", "wk 53", 7, false],
      ["2027-01-04", "wk 1", 2, true],
    ],
  );
  const months = (await getPlatformTimeSeries({ bucket: "month", now: dutch("2027-01-01", "00:30") })).points;
  assert.equal(months.length, 12);
  assert.deepEqual(months.slice(-2).map((p) => [p.key, p.label, p.partial]), [["2026-12-01", "dec", false], ["2027-01-01", "jan", true]]);
});

test("a week that has only begun is no fall in revenue; a real fall names both weeks", async () => {
  const point = (label: string, revenueCents: number, partial = false) =>
    ({ key: label, label, revenueCents, marginCents: 0, slots: 0, filled: 0, fillRate: null, partial });
  assert.equal(detectSwing([point("wk 50", 100_000), point("wk 51", 98_000), point("wk 52", 9_000, true)], "revenueCents"), null);
  const fall = detectSwing([point("wk 50", 100_000), point("wk 51", 50_000), point("wk 52", 90_000, true)], "revenueCents")!;
  assert.deepEqual([fall.direction, fall.pct, fall.prevLabel, fall.lastLabel], ["down", 50, "wk 50", "wk 51"]);
});

test("thirty days start and end at Dutch midnight, over both clock changes", async () => {
  for (const [today, first] of [["2027-04-10", "2027-03-11"], ["2027-11-10", "2027-10-11"]] as const) {
    const before = (await getPlatformRollups(dutch(today, "10:00"))).overallFill.slots;
    const client = await makeClient();
    for (const [day, time] of [[addDaysToKey(first, -1), "23:45"], [first, "00:15"], [addDaysToKey(today, -1), "23:45"], [today, "00:15"]] as const) {
      await makeShift({ clientId: client.id, startsAt: dutch(day, time) });
    }
    assert.equal(before, 0);
    assert.equal((await getPlatformRollups(dutch(today, "10:00"))).overallFill.slots, 2, today);
  }
});

/* ----- what the label says -------------------------------------------------- */

test("filled means a confirmed or completed chef on an agreed place, on every screen", async (t) => {
  const now = new Date();
  const startsAt = dutch(daysAgoISO(2, now), "12:00");
  const client = await makeClient();
  const place = async (status: "open" | "completed" | "cancelled" | "request", headcount: number, chefs: ("confirmed" | "completed" | "accepted" | "cancelled")[]) => {
    const shift = await makeShift({ clientId: client.id, startsAt, status, headcount });
    for (const s of chefs) await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: s });
  };
  await place("open", 3, ["confirmed", "accepted", "cancelled"]);
  await place("completed", 1, ["completed", "completed"]);
  await place("cancelled", 5, ["cancelled"]);
  await place("request", 4, []);

  const roll = await getPlatformRollups(now);
  assert.deepEqual([roll.overallFill.filled, roll.overallFill.slots], [2, 4]);
  assert.equal(roll.fillByRole.reduce((n, r) => n + r.slots, 0), 4);
  assert.equal(roll.fillBySegment.reduce((n, r) => n + r.slots, 0), 4);
  assert.equal(roll.cancelledShifts, 1);

  await runSnapshot(t);
  const { totals } = await getPlatformTimeSeries({ bucket: "week", now });
  assert.deepEqual([totals.filled, totals.slots], [2, 4]);
});

test("revenue is hours times rate: a surcharge is not in it, and the explanation says so", async (t) => {
  const job = await makeJob({ placement: { status: "completed" } });
  const hours = await makeHours({
    placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id,
    adminApprovedAt: dutch(daysAgoISO(1), "12:00"),
  });
  await db.insert(shiftHourSurcharges).values({
    shiftHoursId: hours.id, ruleCode: "nacht", label: "Nachttoeslag", minutes: 480, clientPctBps: 5000, chefPctBps: 5000,
    baseClientRateCents: 4500, baseChefRateCents: 2800, clientAmountCents: 18_000, chefAmountCents: 11_200,
  });
  await runSnapshot(t);
  const { totals } = await getPlatformTimeSeries({ bucket: "week" });
  assert.deepEqual([totals.revenueCents, totals.marginCents], [36_000, 13_600]);
  assert.match(DEFINITIONS.revenue, /zonder toeslagen, doorbelaste kosten, correcties en annuleringskosten/);
  assert.match(DEFINITIONS.rateMargin, /Toeslagen, .* zijn er nog niet af/);
});

test("a chef who did not turn up is counted, and the place is not filled", async () => {
  const now = new Date();
  const yesterday = dutch(daysAgoISO(1, now), "09:00");
  const job = await noShow(yesterday);
  await makeJob({ shift: { startsAt: yesterday }, placement: { status: "no_show" } });
  await makeJob({ shift: { startsAt: yesterday }, placement: { status: "cancelled" } });
  await noShow(dutch(daysAgoISO(40, now), "09:00"));

  const roll = await getPlatformRollups(now);
  assert.equal(roll.noShows, 2);
  assert.equal(roll.overallFill.filled, 0);
  assert.equal(await countNoShows(new Date(0), now, job.chef.id), 1);
});

test("worked hours that nobody approved yet are shown, with who has to act", async () => {
  const past = { startsAt: dutch(daysAgoISO(1), "08:00"), endsAt: dutch(daysAgoISO(1), "16:00") };
  const later = { startsAt: dutch(daysAgoISO(-2), "08:00"), endsAt: dutch(daysAgoISO(-2), "16:00") };
  const row = async (status: "draft" | "submitted" | "client_signed" | "admin_rejected" | "admin_approved" | "void", shift = past) => {
    const j = await makeJob({ shift });
    await makeHours({ placementId: j.placement.id, shiftId: j.shift.id, chefId: j.chef.id, clientId: j.client.id, status });
  };
  await row("draft");
  await row("submitted");
  await row("client_signed");
  await row("admin_rejected");
  await row("admin_approved");
  await row("void");
  await row("draft", later);

  assert.deepEqual(await getUnapprovedHours(), {
    rows: 4,
    hours: 32,
    clientCents: 4 * 8 * 4500,
    waitsFor: { chef: 2, client: 1, office: 1 },
  });
});

test("the client's time to sign is not the office's time to approve", async () => {
  const day = daysAgoISO(3);
  const j = await makeJob({
    shift: { startsAt: dutch(day, "08:00"), endsAt: dutch(day, "16:00"), status: "completed" },
    placement: { status: "completed" },
  });
  await makeHours({
    placementId: j.placement.id, shiftId: j.shift.id, chefId: j.chef.id, clientId: j.client.id,
    submittedAt: dutch(day, "17:00"),
    clientSignedAt: dutch(day, "19:00"),
    adminApprovedAt: dutch(addDaysToKey(day, 1), "19:00"),
  });
  // A shift that is planned or was cancelled makes nobody active.
  await makeJob();
  await makeJob({ shift: { startsAt: dutch(day, "08:00"), status: "cancelled" }, placement: { status: "cancelled" } });
  assert.deepEqual(await getActivityKpis(), { clientSignHours: 2, officeApproveHours: 24, workedChefs: 1, servedClients: 1 });
});

test("work ahead counts every asked place of an agreed shift, up to midnight of the last day", async () => {
  const now = dutch("2027-03-25", "12:00");
  const client = await makeClient();
  const shift = (day: string, time: string, v: object = {}) =>
    makeShift({ clientId: client.id, startsAt: dutch(day, time), clientRateCents: 5000, ...v });
  const today = await shift("2027-03-25", "18:00", { headcount: 2 });
  await makePlacement({ shiftId: today.id, chefId: (await makeChef()).id });
  await shift("2027-03-31", "23:30");
  await shift("2027-04-01", "00:30");
  await shift("2027-03-26", "18:00", { status: "request" });
  await shift("2027-03-26", "18:00", { status: "cancelled" });

  const k = await getKpiBaselines({ now, forwardWindowDays: 7, bookedWindowDays: 7 });
  assert.deepEqual([k.forwardFill.filled, k.forwardFill.slots], [1, 3]);
  assert.equal(k.bookedRevenue.cents, 3 * 8 * 5000);
  assert.equal((await getForecast(now)).totalOpenSlots, 1);
});

test("hours that were sent back count from the last time they were submitted", async () => {
  const day = daysAgoISO(5);
  const hours = async (v: { submittedAt: Date; clientSignedAt: Date; adminApprovedAt?: Date }) => {
    const j = await makeJob({ shift: { startsAt: dutch(day, "08:00"), endsAt: dutch(day, "16:00") } });
    await makeHours({
      placementId: j.placement.id, shiftId: j.shift.id, chefId: j.chef.id, clientId: j.client.id,
      status: v.adminApprovedAt ? "admin_approved" : "submitted", ...v,
    });
  };
  const later = (days: number, time: string) => dutch(addDaysToKey(day, days), time);
  await hours({ submittedAt: dutch(day, "17:00"), clientSignedAt: dutch(day, "20:00"), adminApprovedAt: later(1, "20:00") });
  // Submitted again after the client signed: that signature says nothing about these hours.
  await hours({ submittedAt: later(3, "17:00"), clientSignedAt: dutch(day, "20:00") });
  await hours({ submittedAt: later(3, "17:00"), clientSignedAt: dutch(day, "20:00"), adminApprovedAt: later(4, "20:00") });
  const { clientSignHours, officeApproveHours } = await getActivityKpis();
  assert.deepEqual([clientSignHours, officeApproveHours], [3, 24]);
});

test("the client's page counts the same signatures, and what waits for one", async () => {
  const day = daysAgoISO(5);
  const j = await makeJob({ shift: { startsAt: dutch(day, "08:00"), endsAt: dutch(day, "16:00"), headcount: 3 } });
  const row = async (v: Partial<typeof shiftHours.$inferInsert>) => {
    const placement = await makePlacement({ shiftId: j.shift.id, chefId: (await makeChef()).id });
    await makeHours({ placementId: placement.id, shiftId: j.shift.id, chefId: placement.chefId, clientId: j.client.id, ...v });
  };
  await row({ status: "client_signed", submittedAt: dutch(day, "17:00"), clientSignedAt: dutch(day, "20:00") });
  // Sent in again after a signature, and hours that were taken away before anybody signed.
  await row({ status: "submitted", submittedAt: dutch(addDaysToKey(day, 3), "17:00"), clientSignedAt: dutch(day, "20:00") });
  await row({ status: "void", submittedAt: dutch(day, "17:00") });

  const summary = await getClientSummary(j.client.id);
  assert.deepEqual([summary.pendingSignoff, summary.signoffAvgHours], [1, 3]);
  const verdicts = await getClientHealthVerdicts([j.client.id]);
  assert.deepEqual(verdicts.get(j.client.id), (await getClientHealth(j.client.id))!.verdict);
});

test("a client's filled places follow the same rule: no more than asked, nothing for a cancelled shift", async () => {
  const client = await makeClient();
  const day = daysAgoISO(5);
  const place = async (v: object, chefs: number) => {
    const shift = await makeShift({ clientId: client.id, startsAt: dutch(day, "08:00"), headcount: 1, ...v });
    for (let i = 0; i < chefs; i++) await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "completed" });
  };
  await place({ status: "completed" }, 2);
  await place({ status: "open" }, 0);
  await place({ status: "cancelled" }, 1);
  await place({ status: "cancelled", startsAt: dutch(addDaysToKey(day, 20), "08:00") }, 0);
  const s = await getClientSummary(client.id);
  assert.deepEqual([s.realizedSlots, s.realizedFilled, s.fillRate, s.upcomingShifts], [2, 1, 0.5, 0]);
});

test("a chef who was put back on the shift and worked is no no-show", async () => {
  const now = new Date();
  const job = await noShow(dutch(daysAgoISO(1, now), "09:00"));
  assert.equal(await countNoShows(new Date(0), now), 1);
  await db.update(placements).set({ status: "completed" }).where(eq(placements.id, job.placement.id));
  assert.equal(await countNoShows(new Date(0), now), 0);
});

test("a ranking counts full days, up to yesterday", async () => {
  await euroADay(daysAgoISO(35), daysAgoISO(1));
  const { topEarners, topClients } = await getLeaderboards(30);
  assert.deepEqual([topEarners[0]!.value, topClients[0]!.value], [30 * 60, 30 * 100]);
});

/* ----- what the owner reads -------------------------------------------------- */

test("the report screens say what each figure is", async () => {
  await signIn({ role: "owner" });
  const day = daysAgoISO(1);
  const past = { startsAt: dutch(day, "08:00"), endsAt: dutch(day, "16:00") };
  const j = await makeJob({ shift: past });
  await makeHours({ placementId: j.placement.id, shiftId: j.shift.id, chefId: j.chef.id, clientId: j.client.id, status: "client_signed" });
  await makeShift({ clientId: j.client.id, status: "cancelled", ...past });
  await noShow(past.startsAt);

  for (const page of [
    shown(await ReportingPage({ searchParams: Promise.resolve({}) })),
    shown(await InsightsPage()),
  ]) {
    assert.match(page, /Laatste 7 dagen/);
    assert.match(page, /Tariefmarge = omzet min het uurtarief van de chef\. Toeslagen, werkgeverslasten, onkosten en vaste kosten zijn er nog niet af\./);
    assert.match(page, /8 gewerkte uren \(€ 360,00\) die nog niet zijn goedgekeurd\. Urenbriefjes die wachten: 1 bij kantoor\./);
    assert.match(page, /Geannuleerde diensten en open aanvragen tellen niet mee\./);
    assert.doesNotMatch(page, /Loonkost|Deze week|metrics-snapshot|METRICS\.md/);
  }
  assert.match(shown(await InsightsPage()), /\(1\/2 plekken\)\. Daarnaast is 1 dienst geannuleerd; die telt niet mee\. Niet komen opdagen: 1 ?\./);
  const reporting = shown(await ReportingPage({ searchParams: Promise.resolve({ range: "month" }) }));
  assert.match(reporting, /1\/2 plekken gevuld · 1 dienst geannuleerd \(telt niet mee\) · 1 niet komen opdagen/);
  assert.match(reporting, /Omzet per klant · laatste 365 dagen/);
});

test("the dashboard names both weeks of a swing, and the date of the copy of the old system", async () => {
  await signIn({ role: "owner" });
  const dashboard = async () => words(await show(await DashboardPage({ searchParams: Promise.resolve({}) }), "/admin/business"));

  const month = (first: string) => ({
    month: first, orders: 10, slotsFilled: 9, slotsTotal: 10, hoursFilled: 90, hoursTotal: 100,
    createdAt: new Date("2026-07-04T10:00:00Z"),
  });
  await db.insert(legacyOpsMonths).values([month("2026-05-01"), month("2026-06-01"), month("2026-07-01")]);
  assert.match(await dashboard(), /uit het oude systeem, mei 2026 t\/m juni 2026 \(kopie van 4 juli 2026\)/);

  // Two full weeks: 700 euro in the first, 1400 in the second.
  const client = await makeClient();
  const thisWeek = getAmsterdamWeekRange().startKey;
  for (const [back, cents] of [[14, 70_000], [7, 140_000]] as const) {
    const snapshotDate = addDaysToKey(thisWeek, -back);
    await db.insert(clientMetricsDaily).values({ clientId: client.id, snapshotDate, spendCents: cents, marginCents: 1 });
  }
  const text = await dashboard();
  const swing = detectSwing((await getPlatformTimeSeries({ bucket: "week" })).points, "revenueCents")!;
  assert.ok(text.includes(`Omzet in ${swing.lastLabel} was 100% hoger dan in ${swing.prevLabel}`), text);
  assert.doesNotMatch(text, /deze week .* hoger/);
});
