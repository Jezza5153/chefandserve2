/** The assistant names the same figures as the screens, and says what they mean. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDailyBriefing } from "@/lib/ai/read-model/briefing";
import { buildDemandForecast } from "@/lib/ai/read-model/demand-forecast";
import { buildChefsReportData } from "@/lib/ai/read-model/report-chefs";
import { buildClientsReportData } from "@/lib/ai/read-model/report-clients";
import { buildKpiReportData } from "@/lib/ai/read-model/report-kpi";
import { scanRisksForAi } from "@/lib/ai/read-model/risks";
import { KpiReportDoc } from "@/lib/ai/reports/kpi-report";
import { db } from "@/lib/db/client";
import { chefEvents, chefMetricsDaily, clientMetricsDaily, payrollBatches } from "@/lib/db/schema";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import { addDaysToKey, parseDutchDateTime, shiftMonthKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, readerWith } from "../_support/factories";
import { actor, ask } from "./_tools";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;

/** One euro of revenue on every day from `first` up to and including `last`. */
async function euroADay(first: string, last: string) {
  const chef = await makeChef();
  const client = await makeClient();
  for (let day = first; day <= last; day = addDaysToKey(day, 1)) {
    await db.insert(chefMetricsDaily).values({ chefId: chef.id, snapshotDate: day, revenueCents: 100, payCents: 60, marginCents: 40 });
    await db.insert(clientMetricsDaily).values({ clientId: client.id, snapshotDate: day, spendCents: 100, chefPayCents: 60, marginCents: 40 });
  }
}

const chefs = async (shiftId: string, ...statuses: ("confirmed" | "completed" | "accepted" | "cancelled")[]) => {
  for (const status of statuses) await makePlacement({ shiftId, chefId: (await makeChef()).id, status });
};

test("the overview names the days it covers and what revenue and rate margin are", async () => {
  await euroADay(daysAgoISO(40), daysAgoISO(1));
  const { data, summary } = await ask<{ uitleg: string; geld: Record<string, { omzetEur: number; tariefmargeEur: number }> }>(
    "business.overview",
    {},
    await actor(),
  );
  assert.match(summary, /Laatste 30 dagen, tot en met gisteren: omzet €30,00, tariefmarge €12,00/);
  assert.doesNotMatch(summary, /deze maand/i);
  assert.deepEqual(data.geld.laatste7Dagen, { omzetEur: 7, tariefmargeEur: 2.8 });
  for (const rule of [DEFINITIONS.revenue, DEFINITIONS.rateMargin, DEFINITIONS.filled]) assert.ok(data.uitleg.includes(rule));
});

type Trend = { points: { label: string; opmerking?: string }[]; uitleg: string };

test("the trend keeps the month that still runs apart from the full ones", async (t) => {
  await euroADay("2026-10-01", "2026-12-15");
  t.mock.timers.enable({ apis: ["Date"], now: dutch("2026-12-16", "09:00") });
  const { data, summary } = await ask<Trend>("reports.platform_kpi", {}, await actor());
  assert.deepEqual(data.points.slice(-2).map((p) => p.opmerking), [undefined, "loopt nog, telt tot en met gisteren"]);
  assert.match(summary, /^Laatste volle maand \(nov\): omzet €\s30,00.* dec loopt nog, tot en met gisteren: omzet €\s15,00/);
  assert.ok(data.uitleg.includes(DEFINITIONS.rateMargin));
});

test("on the first day of a month or week the trend says that it has no figures yet", async (t) => {
  await euroADay("2026-10-01", "2027-01-31");
  // The first of February 2027 is a Monday. In UTC it is still January.
  t.mock.timers.enable({ apis: ["Date"], now: dutch("2027-02-01", "00:40") });
  const ctx = await actor();
  const month = await ask<Trend>("reports.platform_kpi", {}, ctx);
  assert.match(month.summary, /^Laatste volle maand \(jan\): omzet €\s31,00.* feb begint vandaag, dus er zijn nog geen cijfers\.$/);
  assert.equal(month.data.points.at(-1)!.opmerking, "begint vandaag, dus er zijn nog geen cijfers");
  assert.match((await ask("reports.platform_kpi", { bucket: "week" }, ctx)).summary, /\(wk 4\): omzet €\s7,00.* wk 5 begint vandaag, dus er zijn nog geen cijfers\.$/);
});

test("an amount is told to the cent, as on the reports page", async () => {
  const client = await makeClient();
  await db.insert(clientMetricsDaily).values({ clientId: client.id, snapshotDate: shiftMonthKey(daysAgoISO(0).slice(0, 7), -1), spendCents: 123456, chefPayCents: 100000, marginCents: 23456 });
  const { data, summary } = await ask<{ points: { revenueEur: number }[] }>("reports.platform_kpi", {}, await actor());
  assert.match(summary, /omzet €\s1\.234,56, tariefmarge €\s234,56/);
  assert.equal(data.points.at(-2)!.revenueEur, 1234.56);
});

test("the report shows six Dutch months of approved hours only", async () => {
  const now = dutch("2027-01-01", "00:30");
  await euroADay("2026-12-01", "2026-12-31");
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: dutch("2026-12-10", "10:00") } });
  await makeHours({ clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id, status: "submitted" });
  const { months, generatedAtLabel } = await buildKpiReportData(now);
  assert.equal(generatedAtLabel, "vrijdag 1 januari 2027");
  assert.equal(months.length, 6);
  assert.deepEqual(months.slice(-2).map((m) => [m.label.replace(/[^a-z0-9() ]/g, ""), m.revenueCents]), [
    ["dec 26", 3100],
    ["jan 27 (loopt nog)", 0],
  ]);
});

/** What a PDF page says, without drawing it. */
function printed(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(printed).join("");
  const props = (node as { props?: { children?: unknown } } | null)?.props;
  return props ? `${printed(props.children)}\n` : "";
}

test("the PDF says rate margin with its meaning, and never compares a month that still runs", async () => {
  await euroADay("2026-10-01", "2026-12-20");
  const words = printed(KpiReportDoc({ data: await buildKpiReportData(dutch("2026-12-21", "09:00")) }));
  assert.match(words, /In de laatste 30 dagen, tot en met gisteren, was de omzet €30 met een tariefmarge van €12 \(40%\)/);
  assert.match(words, /In nov 26 was de omzet lager dan in okt 26: €30 tegen €31/);
  assert.doesNotMatch(words, /deze maand|[^f]marge/i);
  assert.ok(words.includes(DEFINITIONS.rateMargin));
});

test("the chef and client reports count and add up everybody", async () => {
  for (let i = 0; i < 30; i++) await euroADay(daysAgoISO(1), daysAgoISO(1));
  const chefReport = await buildChefsReportData(new Date());
  assert.deepEqual([chefReport.chefs.length, chefReport.totalRevenueCents, chefReport.totalMarginCents], [30, 3000, 1200]);
  const clientReport = await buildClientsReportData(new Date());
  assert.deepEqual([clientReport.clients.length, clientReport.totalRevenueCents, clientReport.totalMarginCents], [30, 3000, 1200]);
});

test("a place is filled by a confirmed chef, never twice, and a request is not a gap", async () => {
  const now = new Date();
  const client = await makeClient({ companyName: "Hotel Vol" });
  const tomorrow = dutch(addDaysToKey(daysAgoISO(0), 1), "12:00");
  const shift = (v: { headcount?: number; status?: "open" | "filled" | "request" }) =>
    makeShift({ clientId: client.id, startsAt: tomorrow, headcount: 1, ...v });
  const twice = await shift({});
  await chefs(twice.id, "confirmed", "confirmed");
  const said = await shift({ status: "filled", headcount: 2 });
  await chefs(said.id, "confirmed", "accepted");
  await shift({ status: "request", headcount: 5 });

  const forecast = await buildDemandForecast(now, 1);
  assert.deepEqual([forecast.totalOpen, forecast.totalShifts], [1, 2]);
  const detail = await ask<{ bezetting: string }>("shifts.detail", { shiftId: said.id }, await actor());
  assert.equal(detail.data.bezetting, "1/2");
  const { risks } = await scanRisksForAi(now);
  const gap = risks.find((r) => r.soort === "onderbezetting");
  // The request of 5 places is work to accept: the planner counts it as open as well.
  assert.match(gap!.melding, /^2 dienst\(en\) binnen 7 dagen met nog open plekken/);
});

test("the forecast says which week is only partly left", async () => {
  const client = await makeClient();
  const now = dutch("2026-12-31", "10:00"); // Thursday of week 53
  await makeShift({ clientId: client.id, startsAt: dutch("2026-12-29", "10:00") });
  await makeShift({ clientId: client.id, startsAt: dutch("2027-01-03", "23:30") });
  await makeShift({ clientId: client.id, startsAt: dutch("2027-01-04", "00:30") });
  const { rows } = await buildDemandForecast(now, 2);
  assert.deepEqual(rows.map((r) => [r.weekNo, r.weekStart, r.shifts, r.opmerking]), [
    [53, "2026-12-28", 1, "deze week, alleen wat nog komt"],
    [1, "2027-01-04", 1, undefined],
  ]);
});

test("the briefing counts a day as filled when every place has a confirmed chef", async () => {
  const now = dutch("2027-03-10", "07:00");
  const client = await makeClient();
  const on = (time: string, status: "open" | "filled" | "cancelled" | "request", headcount = 1) =>
    makeShift({ clientId: client.id, startsAt: dutch("2027-03-10", time), status, headcount });
  await chefs((await on("09:00", "open")).id, "confirmed");
  await chefs((await on("10:00", "filled", 2)).id, "confirmed");
  await on("11:00", "cancelled");
  await on("12:00", "request");
  await makeShift({ clientId: client.id, startsAt: dutch("2027-03-09", "09:00"), status: "cancelled" });

  const { text, data } = await buildDailyBriefing(now, readerWith("shifts.read"));
  assert.match(text, /je dagstart voor woensdag 10 maart/i);
  assert.deepEqual([data.today.shifts, data.today.openShifts, data.yesterday.shifts], [2, 1, 0]);
});

test("a no-show is the one the office reported, for the chef and at that client", async () => {
  const startsAt = dutch(daysAgoISO(5), "12:00");
  const { chef, client, placement } = await makeJob({ shift: { startsAt }, placement: { status: "cancelled" } });
  await db.insert(chefEvents).values({
    chefId: chef.id,
    eventType: "shift_cancelled_by_chef",
    entityType: "placement",
    entityId: placement.id,
    payload: { reason: "no_show" },
  });
  const called = await makeShift({ clientId: client.id, startsAt: dutch(daysAgoISO(4), "12:00") });
  await makePlacement({ shiftId: called.id, chefId: chef.id, status: "cancelled" });

  const ctx = await actor();
  const work = await ask<{ reliability: { noShow: number; cancelled: number } }>("chefs.work_summary", { chefId: chef.id }, ctx);
  assert.deepEqual([work.data.reliability.noShow, work.data.reliability.cancelled], [1, 1]);
  const here = await ask<{ noShows: number; geannuleerd: number }>("chefs.history_at_client", { chefId: chef.id, clientId: client.id }, ctx);
  assert.deepEqual([here.data.noShows, here.data.geannuleerd], [1, 1]);
});

test("a shift that is still to come is not work a chef did for that client", async () => {
  const { chef, client } = await makeJob({ shift: { startsAt: dutch("2099-07-04", "12:00") } });
  const ids = { chefId: chef.id, clientId: client.id };
  const ctx = await actor();
  const before = await ask<{ keerGewerkt: number; laatst: string | null }>("chefs.history_at_client", ids, ctx);
  assert.deepEqual([before.data.keerGewerkt, before.data.laatst], [0, null]);
  assert.match(before.summary, /nog niet eerder/);

  const past = await makeShift({ clientId: client.id, startsAt: dutch("2026-03-02", "12:00") });
  await makePlacement({ shiftId: past.id, chefId: chef.id, status: "completed" });
  const after = await ask<{ keerGewerkt: number; laatst: string | null }>("chefs.history_at_client", ids, ctx);
  assert.deepEqual([after.data.keerGewerkt, after.data.laatst], [1, "2 maart 2026"]);
});

test("where only the hourly rate of the chef is taken off, the assistant says rate margin", async () => {
  const { client, chef, shift, placement } = await makeJob();
  const hours = await makeHours({ clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id });
  await db.insert(payrollBatches).values({
    periodStart: new Date("2027-01-01T00:00:00Z"),
    periodEnd: new Date("2027-01-31T23:59:59Z"),
    rowCount: 1,
    totalChefCostCents: 22400,
    totalClientRevenueCents: 36000,
    totalMarginCents: 13600,
  });
  const ctx = await actor();
  const history = await ask<{ spendEur: number; tariefmargeEur: number; uitleg: string }>("clients.history", { clientId: client.id }, ctx);
  assert.deepEqual([history.data.spendEur, history.data.tariefmargeEur], [360, 136]);
  assert.ok(history.data.uitleg.includes(DEFINITIONS.rateMargin));
  const row = await ask<{ tariefmarge: string; uitleg: string }>("hours.detail", { hoursId: hours.id }, ctx);
  assert.deepEqual([row.data.tariefmarge, row.data.uitleg], ["€136,00", DEFINITIONS.rateMargin]);
  const batches = await ask<{ batches: { periode: string; tariefmarge: string }[] }>("payroll.read", {}, ctx);
  assert.deepEqual([batches.data.batches[0]!.periode, batches.data.batches[0]!.tariefmarge], ["1 januari 2027 – 31 januari 2027", "€136"]);
});

test("hours a client has signed no longer count as waiting for its signature", async () => {
  const { client, chef, shift, placement } = await makeJob();
  await makeHours({ clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id, status: "submitted", submittedAt: new Date() });
  const other = await makeJob();
  await makeHours({ clientId: other.client.id, chefId: other.chef.id, shiftId: other.shift.id, placementId: other.placement.id, status: "client_signed" });
  const { data } = await ask<{ clients: { clientId: string }[] }>("clients.signoff_backlog", {}, await actor());
  assert.deepEqual(data.clients.map((c) => c.clientId), [client.id]);
});
