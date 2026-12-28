/** A night shift in the night the clock changes: what the chef types, the client signs and the office approves. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { eq } from "drizzle-orm";

import AdminHoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import { HoursForm } from "@/app/(chef)/chef/hours/[placementId]/HoursForm";
import ChefHoursFormPage from "@/app/(chef)/chef/hours/[placementId]/page";
import ClientHoursPage from "@/app/(client)/client/shifts/[shiftId]/hours/page";
import { GET as chefFeed } from "@/app/chef/calendar.ics/route";
import { GET as clientFeed } from "@/app/client/calendar.ics/route";
import { deriveCalendarToken } from "@/lib/calendar/ics";
import { db } from "@/lib/db/client";
import { placements, shiftHours, shifts, users } from "@/lib/db/schema";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOn, form, makeWorkedJob, read, show, textOf } from "./_hours";

useDatabase();
// The day after the last of these shifts: hours are sent once a shift is over.
beforeEach(() => mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime("2027-11-01", "12:00")! }));
afterEach(() => mock.timers.reset());

type Query = Record<string, string>;
const chefPage = (placementId: string, query: Query = {}) =>
  ChefHoursFormPage({ params: Promise.resolve({ placementId }), searchParams: Promise.resolve(query) });
const clientPage = (shiftId: string) =>
  ClientHoursPage({ params: Promise.resolve({ shiftId }), searchParams: Promise.resolve({}) });
const officePage = (id: string) =>
  AdminHoursDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });

const fieldsOf = (html: string) => [...html.matchAll(/type="datetime-local"[^>]*?value="([^"]*)"/g)].map((m) => m[1]);
const saved = async (id: string) => (await db.select().from(shiftHours).where(eq(shiftHours.id, id)))[0]!;

/** Planned from 22:00 to 06:00 Dutch time, with the hours still to fill in. */
async function nightShift(evening: string, morning: string) {
  const startsAt = parseDutchDateTime(evening, "22:00")!;
  const endsAt = parseDutchDateTime(morning, "06:00")!;
  const job = await makeWorkedJob({ status: "draft", startedAt: startsAt, endedAt: endsAt });
  await db.update(shifts).set({ startsAt, endsAt }).where(eq(shifts.id, job.shift.id));
  return job;
}

for (const night of [
  { clock: "forward", evening: "2027-03-27", morning: "2027-03-28", day: "zaterdag 27 maart", planned: "7 uur", worked: 420, says: "7 uur" },
  { clock: "back", evening: "2027-10-30", morning: "2027-10-31", day: "zaterdag 30 oktober", planned: "9 uur", worked: 540, says: "9 uur" },
]) {
  test(`the clock goes ${night.clock}: chef, client and office see the same times and the same length`, async () => {
    const job = await nightShift(night.evening, night.morning);
    const start = `${night.evening}T22:00`;
    const end = `${night.morning}T06:30`;

    // The chef opens the form, finds the planned times in it, and stayed half an hour longer.
    await job.asChef();
    const page = await chefPage(job.placement.id);
    assert.deepEqual(fieldsOf(show(page)), [start, `${night.morning}T06:00`]);
    assert.match(read(page), new RegExp(`${night.day} Gepland: 22:00 – 06:00 .*Totaal gewerkt ${night.planned} `));
    const typing = <HoursForm placementId="p" defaultStart={start} defaultEnd={end} defaultBreakMinutes={30} defaultNotes="" chefRateCents={2800} submitAction={() => {}} errorMsg={null} />;
    assert.match(read(typing), new RegExp(`Totaal gewerkt ${night.says} `));
    const sent = form({ placementId: job.placement.id, startedAt: start, endedAt: end, breakMinutes: "30" });
    assert.equal(await redirectOf(actionOn(page, "submitHours")(sent)), "/chef/hours?ok=submitted");

    const row = await saved(job.hours.id);
    const moments = [row.startedAt, row.endedAt, row.workedMinutes];
    assert.deepEqual(moments, [job.hours.startedAt, parseDutchDateTime(end), night.worked]);

    await job.asClient();
    const receipt = await clientPage(job.shift.id);
    const seen = new RegExp(`Ingevuld 22:00 – 06:30 Pauze 30 minuten Totaal ${night.says} `);
    assert.match(read(receipt), new RegExp(`${night.day} Gepland: 22:00 – 06:00 `));
    assert.match(read(receipt), seen);
    await redirectOf(actionOn(receipt, "sign")(form({ hoursId: row.id, shiftId: job.shift.id })));

    await signIn({ role: "owner" });
    const office = await officePage(row.id);
    assert.match(read(office), new RegExp(`${night.day} .*Gepland 22:00 – 06:00 Ingevuld 22:00 – 06:30 `));
    assert.match(read(office), new RegExp(`Totaal ${night.says} `));
    await redirectOf(actionOn(office, "approve")(form({ hoursId: row.id })));

    const approved = await saved(row.id);
    assert.equal(approved.status, "admin_approved");
    assert.deepEqual([approved.startedAt, approved.endedAt, approved.workedMinutes], moments);
  });
}

test("hours that come back are found as they were sent, and sending them again changes nothing", async () => {
  for (const [evening, morning, worked] of [["2027-03-27", "2027-03-28", 420], ["2027-10-30", "2027-10-31", 540]] as const) {
    const job = await nightShift(evening, morning);
    const typed = [`${evening}T23:00`, `${morning}T07:00`] as const;
    const send = async () => {
      await job.asChef();
      const page = await chefPage(job.placement.id);
      const sent = form({ placementId: job.placement.id, startedAt: typed[0], endedAt: typed[1], breakMinutes: "0" });
      await redirectOf(actionOn(page, "submitHours")(sent));
      return saved(job.hours.id);
    };
    const first = await send();
    assert.equal(first.workedMinutes, worked);

    await job.asClient();
    const receipt = await clientPage(job.shift.id);
    await redirectOf(actionOn(receipt, "reject")(form({ hoursId: first.id, shiftId: job.shift.id, clientNotes: "Klopt dit?" })));

    await job.asChef();
    assert.deepEqual(fieldsOf(show(await chefPage(job.placement.id))), typed);
    const again = await send();
    assert.equal(again.status, "submitted");
    assert.deepEqual([again.startedAt, again.endedAt, again.workedMinutes], [first.startedAt, first.endedAt, worked]);
  }
});

test("a time in the hour that comes twice stays the one it was, until the chef types another", async () => {
  // Planned until the second 02:30: from 22:00 that is five and a half hours.
  const job = await nightShift("2027-10-30", "2027-10-31");
  const second = new Date("2027-10-31T01:30:00Z");
  await db.update(shiftHours).set({ endedAt: second });
  await job.asChef();
  const page = await chefPage(job.placement.id);
  assert.deepEqual(fieldsOf(show(page)), ["2027-10-30T22:00", "2027-10-31T02:30"]);
  assert.match(read(page), /Totaal gewerkt 5 uur 30 min /);

  const send = async (startedAt: string, endedAt: string) => {
    await redirectOf(actionOn(page, "submitHours")(form({ placementId: job.placement.id, startedAt, endedAt, breakMinutes: "0" })));
    const { workedMinutes, ...row } = await saved(job.hours.id);
    await db.update(shiftHours).set({ status: "draft" });
    return [row.endedAt.toISOString(), workedMinutes];
  };
  assert.deepEqual(await send("2027-10-30T22:15", "2027-10-31T02:30"), [second.toISOString(), 315]);
  assert.deepEqual(await send("2027-10-30T22:15", "2027-10-31T03:00"), ["2027-10-31T02:00:00.000Z", 345]);
});

test("a time that the clock skips is not saved, and the chef reads why next to what he typed", async () => {
  const job = await nightShift("2027-03-27", "2027-03-28");
  await job.asChef();
  const typed = { startedAt: "2027-03-27T22:00", endedAt: "2027-03-28T02:30" };
  const send = actionOn(await chefPage(job.placement.id), "submitHours");
  const url = new URL(await redirectOf(send(form({ placementId: job.placement.id, ...typed }))), "http://x");
  assert.equal((await saved(job.hours.id)).status, "draft");

  const query = Object.fromEntries(url.searchParams);
  const html = show(await chefPage(job.placement.id, query));
  assert.deepEqual(fieldsOf(html), [typed.startedAt, typed.endedAt]);
  assert.match(textOf(html), /klaar\? 02:30 bestaat niet op 28 maart: .*Kies een tijd vóór 02:00 of vanaf 03:00\./);
});

test("the calendar on a phone gets the two moments of the shift", async () => {
  const secret = "a-secret-for-this-test-only-000000";
  const job = await nightShift("2027-10-30", "2027-10-31");
  await db.update(placements).set({ status: "confirmed" });
  for (const [feed, login] of [[chefFeed, job.asChef], [clientFeed, job.asClient]] as const) {
    const { id } = await login();
    await db.update(users).set({ calendarTokenSecret: secret }).where(eq(users.id, id));
    const token = encodeURIComponent(deriveCalendarToken({ userId: id, secret }));
    const text = await (await feed(new Request(`http://localhost/calendar.ics?token=${token}`))).text();
    assert.match(text, /DTSTART:20271030T200000Z\r\nDTEND:20271031T050000Z/);
  }
});

test("other mistakes in the times bring the chef back to what he typed", async () => {
  const job = await nightShift("2027-06-12", "2027-06-13");
  await job.asChef();
  const send = actionOn(await chefPage(job.placement.id), "submitHours");
  for (const [endedAt, breakMinutes, sentence] of [
    ["2027-06-12T21:00", "0", /Eindtijd moet later zijn dan starttijd/],
    ["2027-06-12T23:00", "60", /Pauze kan niet langer zijn dan je totale werktijd/],
    ["morgen", "0", /Eindtijd moet later zijn dan starttijd/],
  ] as const) {
    const sent = form({ placementId: job.placement.id, startedAt: "2027-06-12T22:00", endedAt, breakMinutes });
    const url = new URL(await redirectOf(send(sent)), "http://x");
    const html = show(await chefPage(job.placement.id, Object.fromEntries(url.searchParams)));
    assert.match(textOf(html), sentence);
    assert.deepEqual(fieldsOf(html), ["2027-06-12T22:00", endedAt]);
  }
  assert.equal((await saved(job.hours.id)).status, "draft");
});

test("a chef who reads English sees the day in English and the same Dutch times", async (t) => {
  env.I18N_ENABLED = "true";
  t.after(() => void (env.I18N_ENABLED = undefined));
  const job = await nightShift("2027-06-12", "2027-06-13");
  await job.asChef();
  cookieJar.set("cs_locale", "en");
  assert.match(read(await chefPage(job.placement.id)), /Saturday 12 June .*22:00 – 06:00/);
});
