/** Mails, notifications and jobs: the day and the time somebody reads are Dutch ones. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import RoutesPage from "@/app/(admin)/admin/system/notifications/page";
import { GET as preplan } from "@/app/api/cron/ai-preplan/route";
import { GET as dailyBriefing } from "@/app/api/cron/daily-briefing/route";
import { TrustTimeline } from "@/components/hours/TrustTimeline";
import { NotificationsPage } from "@/components/NotificationsPage";
import { invalidateSettingCache } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import { businessSettings, matchIntel, notificationRoutes, notifications, privacyRequests } from "@/lib/db/schema";
import {
  getChefIntelSnapshot,
  getProvenMatchOpportunities,
  getQuietClients,
  getReactivationChefs,
} from "@/lib/domain/intel";
import { createPrivacyRequest, extendSla } from "@/lib/domain/privacy";
import { buildExportFiles, collectUserData } from "@/lib/domain/privacy-export";
import { resolveSubject } from "@/lib/domain/privacy-subject";
import { listOpenShiftsForChef } from "@/lib/domain/shift-interests";
import { formatDutchStamp, parseDutchDateTime } from "@/lib/dutch-time";
import { formatShiftWhen } from "@/lib/email";
import { timelineDots } from "@/lib/hours-labels";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { makeWorkedJob, read, textOf } from "./_hours";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;

/** Stand still at a Dutch time, without stopping the timers of the database. */
const at = (t: TestContext, day: string, time: string) =>
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });

test("a shift mail names the Dutch day and times, and both days of a long shift", () => {
  assert.equal(
    formatShiftWhen(dutch("2027-06-13", "00:30"), dutch("2027-06-13", "08:00")),
    "zondag 13 juni 2027, 00:30–08:00",
  );
  assert.equal(
    formatShiftWhen(dutch("2027-06-12", "17:00"), dutch("2027-06-13", "01:00")),
    "zaterdag 12 juni 2027, 17:00–01:00",
  );
  assert.equal(
    formatShiftWhen(dutch("2027-01-30", "17:00"), dutch("2027-01-31", "18:00")),
    "zaterdag 30 januari 2027, 17:00 – zondag 31 januari 2027, 18:00",
  );
});

test("a log shows the Dutch day and the time to the second", () => {
  assert.equal(formatDutchStamp("2027-06-12T22:00:05Z"), "13-6-2027, 00:00:05");
  assert.equal(formatDutchStamp("2027-01-12T23:00:05Z", "en-GB"), "13/01/2027, 00:00:05");
});

test("the subject of the briefing has the day it is about", async (t) => {
  at(t, "2027-06-14", "00:30");
  await signIn({ role: "owner" });
  await db.insert(businessSettings).values({ key: "daily_briefing", value: { enabled: true, hour: 0, channels: {} } });
  invalidateSettingCache();
  await dailyBriefing(cronRequest());
  assert.deepEqual(mails.map((m) => m.subject), ["Je dagstart — maandag 14 juni"]);
});

test("an older notification and the last change of a route show the Dutch day", async (t) => {
  const user = await signIn({ role: "super_admin" });
  const night = dutch("2026-07-10", "00:15");
  await db.insert(notifications).values({ userId: user.id, type: "x", title: "Titel", createdAt: night });
  const rows = await db.select().from(notifications);
  const nothing = async () => {};
  t.mock.timers.enable({ apis: ["Date"], now: dutch("2026-12-01", "12:00") });
  assert.match(read(<NotificationsPage rows={rows} unreadCount={1} markReadAction={nothing} markAllReadAction={nothing} />), /10 jul 2026/);

  await db.insert(notificationRoutes).values({ event: "error_critical", recipients: [], updatedAt: night });
  assert.match(read(await RoutesPage({ searchParams: Promise.resolve({}) })), /Laatst bewerkt 10-7-2026/);
});

test("a privacy request is due after thirty calendar days, and the mail says that day", async (t) => {
  at(t, "2027-10-02", "00:30"); // the clock goes back on 31 October
  const made = await createPrivacyRequest({ type: "access", requesterEmail: "vraag@test.invalid", originalChannel: "email" });
  assert.ok(made.ok);
  assert.match(textOf(mails.at(-1)!.html), /1 november 2027/);
  const [request] = await db.select().from(privacyRequests);
  assert.deepEqual(request!.dueDate, dutch("2027-11-01", "23:59"));

  const { id: actorId } = await signIn();
  await extendSla({ requestId: made.id, actorId, reason: "Veel werk", newDueDate: dutch("2027-12-01", "00:30") });
  assert.match(textOf(mails.at(-1)!.html), /1 december 2027/);

  t.mock.timers.setTime(dutch("2027-11-01", "00:20").getTime());
  const files = await buildExportFiles(await collectUserData(await resolveSubject(request!)));
  assert.match(Object.values(files).join("\n"), /Gegenereerd op 1 november 2027/);
});

test("seven days ahead for the roster and four weeks ahead for a chef are whole days", async (t) => {
  process.env.AI_PREPLAN_ENABLED = "true";
  t.after(() => delete process.env.AI_PREPLAN_ENABLED);
  at(t, "2099-06-15", "12:00");
  await signIn({ role: "owner" });
  const { id: clientId } = await makeClient();
  await makeShift({ clientId, startsAt: dutch("2099-06-21", "23:00") });
  await makeShift({ clientId, startsAt: dutch("2099-06-22", "09:00") });
  assert.equal((await (await preplan(cronRequest())).json()).openSlotsBefore, 1);

  const last = await makeShift({ clientId, startsAt: dutch("2099-07-12", "23:00") });
  const later = await makeShift({ clientId, startsAt: dutch("2099-07-13", "09:00") });
  const open = (await listOpenShiftsForChef((await makeChef()).id)).map((s) => s.shiftId);
  assert.deepEqual([open.includes(last.id), open.includes(later.id)], [true, false]);
});

test("days without work are days on the calendar", async (t) => {
  at(t, "2027-06-15", "09:00");
  const client = await makeClient();
  const chef = await makeChef();
  for (const day of ["2027-05-20", "2027-05-25"]) {
    const shift = await makeShift({ clientId: client.id, startsAt: dutch(day, "20:00"), status: "completed" });
    await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
  }
  assert.deepEqual((await getReactivationChefs({ thresholdDays: 21 })).rows.map((c) => c.daysSince), [21]);
  assert.deepEqual(await getReactivationChefs({ thresholdDays: 22 }), { rows: [], total: 0 });
  assert.deepEqual((await getQuietClients({ thresholdDays: 21 })).rows.map((c) => c.daysSince), [21]);
  assert.deepEqual(await getQuietClients({ thresholdDays: 22 }), { rows: [], total: 0 });
  assert.equal((await getChefIntelSnapshot(chef.id))!.daysSinceLastWorked, 21);
});

test("'laatste 30 dagen' of a chef starts at midnight, thirty days ago", async (t) => {
  at(t, "2027-06-15", "09:00");
  const { chef, client } = await makeJob();
  for (const [adminApprovedAt, workedMinutes] of [
    [dutch("2027-05-15", "23:50"), 60],
    [dutch("2027-05-16", "00:10"), 120],
  ] as const) {
    const shift = await makeShift({ clientId: client.id });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id });
    await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, adminApprovedAt, workedMinutes });
  }
  assert.equal((await getChefIntelSnapshot(chef.id))!.patterns.earned30dCents, 2 * 2800);
});

test("a chef the client wants back is suggested for the next fourteen days", async (t) => {
  at(t, "2099-06-15", "12:00");
  const client = await makeClient();
  const chef = await makeChef();
  await db.insert(matchIntel).values({ clientId: client.id, chefId: chef.id, wouldRehire: true });
  const last = await makeShift({ clientId: client.id, startsAt: dutch("2099-06-28", "23:00") });
  await makeShift({ clientId: client.id, startsAt: dutch("2099-06-29", "09:00") });
  assert.deepEqual((await getProvenMatchOpportunities()).map((o) => o.shiftId), [last.id]);
});

test("the steps of the hours have dates in the language of the reader", async () => {
  const { hours } = await makeWorkedJob({ submittedAt: dutch("2027-05-22", "00:10") });
  const steps = timelineDots(hours);
  assert.match(read(<TrustTimeline steps={steps} />), /✓ 22 mei/);
  assert.match(read(<TrustTimeline steps={steps} locale="en-GB" />), /✓ 22 May/);
});

test("a shift that is still to come is no work yet: the days without work count from the last one that started", async (t) => {
  at(t, "2027-06-15", "09:00");
  const client = await makeClient();
  const chef = await makeChef();
  const on = async (day: string, time: string) => {
    const shift = await makeShift({ clientId: client.id, startsAt: dutch(day, time), status: "filled" });
    await makePlacement({ shiftId: shift.id, chefId: chef.id });
  };
  const days = async () => (await getChefIntelSnapshot(chef.id))!.daysSinceLastWorked;
  await on("2027-06-20", "18:00");
  assert.equal(await days(), null);
  await on("2027-06-01", "18:00");
  assert.equal(await days(), 14);
});
