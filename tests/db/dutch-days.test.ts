/** Birthdays, the week before, tomorrow morning and the hours in a mail: in Dutch days and times. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { agendaEvents, chefMetricsDaily, clients, placements } from "@/lib/db/schema";
import { getChefCards } from "@/lib/domain/chef-cards";
import { getChefForecastEarnings } from "@/lib/domain/chef-forecast";
import { announceHoursToSign } from "@/lib/domain/hours";
import { getPeopleMoments } from "@/lib/domain/people-moments";
import { createLowRatingFollowUp } from "@/lib/domain/rating-follow-up";
import { copyLastWeek } from "@/lib/domain/roster-autofill";
import { dutchInputValue, getAmsterdamWeekRange, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { makeWorkedJob, textOf } from "./_hours";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const standAt = (t: TestContext, day: string, time: string) =>
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });

test("a birthday is today from Dutch midnight on, on the card and in the list of moments", async (t) => {
  standAt(t, "2027-07-02", "00:30");
  const chef = await makeChef({ dateOfBirth: "1990-07-02", joinedAt: new Date("2024-07-02") });
  await db.insert(chefMetricsDaily).values({ chefId: chef.id, snapshotDate: "2027-07-01", hoursWorkedMinutes: 480 });

  const card = (await getChefCards([chef.id])).get(chef.id)!;
  assert.deepEqual([card.birthdayInDays, card.lastWorkedDaysAgo, card.tenureYears], [0, 1, 3]);
  const moments = await getPeopleMoments();
  assert.deepEqual(moments.map((m) => [m.kind, m.inDays]).sort(), [["anniversary", 0], ["birthday", 0]]);
  assert.match(moments.find((m) => m.kind === "anniversary")!.label, /^3 jaar bij ons/);
});

test("somebody who worked today worked today, also in the evening", async (t) => {
  standAt(t, "2027-07-02", "21:00");
  const chef = await makeChef({ joinedAt: new Date("2024-07-03") });
  await db.insert(chefMetricsDaily).values({ chefId: chef.id, snapshotDate: "2027-07-02", hoursWorkedMinutes: 480 });
  const card = (await getChefCards([chef.id])).get(chef.id)!;
  assert.deepEqual([card.lastWorkedDaysAgo, card.tenureYears], [0, 2]);
});

test("an anniversary later this month is this year's, one in January is next year's", async (t) => {
  standAt(t, "2026-12-28", "12:00");
  await makeChef({ fullName: "Anna", joinedAt: new Date("2025-12-30") });
  await makeChef({ fullName: "Bram", joinedAt: new Date("2025-01-04") });
  assert.deepEqual(
    (await getPeopleMoments()).map((m) => [m.name, m.inDays, m.label]),
    [
      ["Anna", 2, "1 jaar bij ons over 2 dagen"],
      ["Bram", 7, "2 jaar bij ons over 7 dagen"],
    ],
  );
});

for (const [monday, before, tooEarly] of [
  ["2027-06-14", "2027-06-07", "2027-06-06"],
  ["2027-03-29", "2027-03-22", "2027-03-21"], // after the week in which the clock goes forward
  ["2027-11-01", "2027-10-25", "2027-10-24"], // after the week in which it goes back
] as const) {
  test(`copying last week into ${monday} takes the Dutch week before it, whole and nothing more`, async () => {
    const client = await makeClient();
    const actor = await makeUser();
    const work = async (day: string, time: string) => {
      const shift = await makeShift({ clientId: client.id, startsAt: dutch(day, time), status: "completed" });
      const chef = await makeChef();
      await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
      return chef.id;
    };
    const { startUtc, endUtc } = getAmsterdamWeekRange(monday);
    const nightChef = await work(before, "00:30");
    await work(tooEarly, "23:30");
    const night = await makeShift({ clientId: client.id, startsAt: dutch(monday, "00:30") });
    // Nobody worked on Sunday in the week before, only in the week before that.
    await makeShift({ clientId: client.id, startsAt: new Date(endUtc.getTime() - 1_800_000) });

    const copied = await copyLastWeek({ startUtc, endUtc, actorUserId: actor.id });
    assert.deepEqual([copied.filled, copied.openSlotsBefore], [1, 2]);
    const [draft] = await db.select().from(placements).where(eq(placements.shiftId, night.id));
    assert.deepEqual([draft!.chefId, draft!.status], [nightChef, "draft"]);
  });
}

for (const [today, tomorrow] of [
  ["2027-07-02", "2027-07-03"],
  ["2027-03-27", "2027-03-28"],
  ["2027-10-30", "2027-10-31"],
] as const) {
  test(`the call after a low rating is at nine in the morning on ${tomorrow}`, async (t) => {
    standAt(t, today, "00:30");
    process.env.RATING_FOLLOWUP_ENABLED = "true";
    t.after(() => delete process.env.RATING_FOLLOWUP_ENABLED);
    await signIn({ role: "owner" });
    const { client, chef, shift } = await makeJob();
    await createLowRatingFollowUp({
      clientId: client.id,
      companyName: client.companyName,
      chefId: chef.id,
      chefName: chef.fullName,
      shiftId: shift.id,
      stars: 1,
      createdBy: (await makeUser()).id,
    });
    const [event] = await db.select().from(agendaEvents);
    assert.equal(dutchInputValue(event!.startsAt), `${tomorrow}T09:00`);
  });
}

test("what a chef will earn in the coming 28 days is the same in the morning and in the evening", async (t) => {
  const client = await makeClient();
  const chef = await makeChef({ hourlyRateMinCents: 2000, hourlyRateMaxCents: 2000 });
  // 28 days from Friday 5 March run through Thursday 1 April; the clock goes forward in between.
  for (const [day, time] of [
    ["2027-03-05", "23:30"],
    ["2027-03-28", "23:30"],
    ["2027-03-29", "00:30"],
    ["2027-04-01", "23:30"],
    ["2027-04-02", "00:00"],
  ] as const) {
    const shift = await makeShift({ clientId: client.id, startsAt: dutch(day, time), status: "filled" });
    await makePlacement({ shiftId: shift.id, chefId: chef.id });
  }
  for (const time of ["00:30", "09:00", "23:00"]) {
    t.mock.timers.reset();
    standAt(t, "2027-03-05", time);
    const forecast = await getChefForecastEarnings(chef.id);
    assert.deepEqual(
      forecast.weeks.map((w) => [w.weekStart, w.shifts, w.minCents]),
      [
        ["2027-03-01", 1, 16_000],
        ["2027-03-22", 1, 16_000],
        ["2027-03-29", 2, 32_000],
      ],
      time,
    );
  }
});

test("the mail that asks a client to sign names the Dutch times", async () => {
  const job = await makeWorkedJob({ startedAt: dutch("2026-10-12", "10:15"), endedAt: dutch("2026-10-12", "18:30") });
  await db.update(clients).set({ email: "hotel@test.invalid" }).where(eq(clients.id, job.client.id));
  await announceHoursToSign(job.hours.id);
  const mail = textOf(mails[0]!.html);
  assert.match(mail, /10:00 tot 18:00/);
  assert.match(mail, /10:15 tot 18:30/);
});
