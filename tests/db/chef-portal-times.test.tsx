/** Days and times in the chef portal: a day starts at midnight in the Netherlands, whatever the server or the phone says. */
import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import ChefAvailabilityPage from "@/app/(chef)/chef/availability/page";
import ChefDocumentsPage from "@/app/(chef)/chef/documenten/page";
import ChefEarningsPage from "@/app/(chef)/chef/earnings/page";
import ChefHoursPage from "@/app/(chef)/chef/hours/page";
import ChefOpenPage from "@/app/(chef)/chef/open/page";
import ChefHomePage from "@/app/(chef)/chef/page";
import ChefProfilePage from "@/app/(chef)/chef/profile/page";
import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import ChefShiftsPage from "@/app/(chef)/chef/shifts/page";
import { db } from "@/lib/db/client";
import { chefAvailability, chefDocuments, placementComments, placements } from "@/lib/db/schema";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { nl } from "@/lib/i18n/dictionaries/nl";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import type { Locale } from "@/lib/i18n/locales";

import { useDatabase } from "../_support/db";
import { makeClient, makeHours, makePlacement, makeShift } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";

useDatabase();
afterEach(() => {
  process.env.TZ = "UTC";
  env.I18N_ENABLED = env.CHEF_OPEN_SHIFTS_ENABLED = undefined;
});

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const nowIs = (t: TestContext, day: string, time: string) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
};

/** A confirmed shift of six hours for this chef, at a client named after the day. */
async function job(chefId: string, day: string, time: string) {
  const client = await makeClient({ companyName: `Hotel van ${day} ${time}` });
  const startsAt = dutch(day, time);
  const endsAt = new Date(startsAt.getTime() + 6 * 3600_000);
  const shift = await makeShift({ clientId: client.id, status: "filled", startsAt, endsAt });
  const placement = await makePlacement({ shiftId: shift.id, chefId, status: "confirmed" });
  return { client, shift, placement };
}

const home = async () => words(await show(await ChefHomePage({ searchParams: Promise.resolve({}) })));
/** What stands under "Vandaag", up to the next heading. */
const today = (text: string) => text.match(/ Vandaag (.*?)Actie nodig /)?.[1] ?? "";

test("the greeting goes by the clock in the Netherlands", async (t) => {
  await chefLogin();
  for (const [day, time, greeting] of [
    ["2027-07-10", "00:30", "Goedemorgen"],
    ["2027-07-10", "11:59", "Goedemorgen"],
    ["2027-07-10", "12:00", "Goedemiddag"],
    ["2027-01-10", "17:59", "Goedemiddag"],
    ["2027-01-10", "18:00", "Goedenavond"],
  ] as const) {
    nowIs(t, day, time);
    assert.ok((await home()).includes(greeting), `${day} ${time}`);
  }
});

test("'Vandaag' runs from midnight to midnight, also in the night the clock changes", async (t) => {
  const { chef } = await chefLogin();
  const at = (day: string, time: string) => `Hotel van ${day} ${time}`;
  for (const [before, day, after] of [
    ["2027-07-09", "2027-07-10", "2027-07-11"],
    ["2027-03-27", "2027-03-28", "2027-03-29"],
    ["2027-10-30", "2027-10-31", "2027-11-01"],
    ["2027-12-31", "2028-01-01", "2028-01-02"],
  ] as const) {
    await job(chef.id, before, "23:30");
    await job(chef.id, day, "00:15");
    await job(chef.id, day, "23:45");
    await job(chef.id, after, "00:00");
    for (const time of ["00:05", "23:40"]) {
      nowIs(t, day, time);
      const shown = today(await home());
      assert.ok(shown.includes(`${at(day, "00:15")} 00:15 – `), shown);
      assert.ok(shown.includes(at(day, "23:45")), shown);
      assert.equal(shown.includes(at(before, "23:30")), time === "00:05", "only while it is still running");
      assert.ok(!shown.includes(at(after, "00:00")), shown);
    }
  }
});

test("the next shift counts down in hours, then in days on the calendar", async (t) => {
  const { chef } = await chefLogin();
  await job(chef.id, "2027-07-12", "09:00");
  for (const [day, time, says] of [
    ["2027-07-11", "10:00", "over 23 uur · maandag 12 juli"],
    ["2027-07-11", "08:00", "morgen · maandag 12 juli"],
    // Less than two days, but two days on the calendar.
    ["2027-07-10", "23:00", "over 2 dagen · maandag 12 juli"],
    ["2027-07-10", "00:30", "over 2 dagen · maandag 12 juli"],
    ["2027-06-28", "00:30", "over 14 dagen · maandag 12 juli"],
  ] as const) {
    nowIs(t, day, time);
    assert.ok((await home()).includes(says), `${day} ${time}: ${says}`);
  }
  nowIs(t, "2027-06-27", "23:30");
  assert.doesNotMatch(await home(), /over 15 dagen/);
});

test("'Afgerond deze maand' starts at midnight on the first", async (t) => {
  const { chef } = await chefLogin();
  for (const [day, time] of [["2027-06-30", "23:30"], ["2027-07-01", "00:30"]] as const) {
    const { client, shift, placement } = await job(chef.id, day, time);
    await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, startedAt: shift.startsAt });
  }
  nowIs(t, "2027-07-01", "01:00");
  const text = words(await show(await ChefHoursPage()));
  assert.match(text, /Hotel van 2027-07-01 00:30/);
  assert.match(text, /donderdag 1 juli/);
  assert.doesNotMatch(text, /Hotel van 2027-06-30/);
});

test("a night shift stays on the start screen until it ends", async (t) => {
  const { chef } = await chefLogin();
  await job(chef.id, "2027-07-09", "22:00"); // until 04:00
  await job(chef.id, "2027-07-09", "10:00");
  const seen = [];
  for (const [day, time] of [["2027-07-09", "23:30"], ["2027-07-10", "00:30"], ["2027-07-10", "03:59"], ["2027-07-10", "04:01"]] as const) {
    nowIs(t, day, time);
    seen.push([...today(await home()).matchAll(/Hotel van \S+ (\S+)/g)].map((m) => m[1]));
  }
  assert.deepEqual(seen, [["10:00", "22:00"], ["22:00"], ["22:00"], []]);
});

test("a night shift reads the same in Dutch and in English", async (t) => {
  nowIs(t, "2027-07-09", "12:00");
  env.I18N_ENABLED = env.CHEF_OPEN_SHIFTS_ENABLED = "true";
  const { chef } = await chefLogin();
  const { client, placement } = await job(chef.id, "2027-07-10", "20:00");
  const startsAt = dutch("2027-07-17", "22:00");
  await makeShift({ clientId: client.id, startsAt, endsAt: dutch("2027-07-18", "04:00") });
  const read = async () => {
    const detail = { params: Promise.resolve({ placementId: placement.id }), searchParams: Promise.resolve({}) };
    return [await ChefShiftsPage(), await ChefShiftDetailPage(detail), await ChefOpenPage({ searchParams: Promise.resolve({}) })];
  };
  const [shifts, detail, open] = await Promise.all((await read()).map(async (page) => words(await show(page))));
  assert.match(shifts!, /za 10 jul · 20:00–02:00/);
  assert.match(detail!, /zaterdag 10 juli 2027, 20:00–02:00/);
  assert.match(open!, /za 17 jul · 22:00–04:00/);
  cookieJar.set("cs_locale", "en");
  const [enShifts, enDetail, enOpen] = await Promise.all((await read()).map(async (page) => words(await show(page))));
  assert.match(enShifts!, /Sat,? 10 Jul · 20:00–02:00/);
  assert.match(enDetail!, /Saturday,? 10 July 2027, 20:00–02:00/);
  assert.match(enOpen!, /Sat,? 17 Jul · 22:00–04:00/);
});

test("the steps of the hours are in the language the chef chose", async () => {
  env.I18N_ENABLED = "true";
  const { chef } = await chefLogin();
  const { client, shift, placement } = await job(chef.id, "2027-07-10", "20:00");
  await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status: "submitted" });
  const read = async () => words(await show(await ChefHoursPage()));
  assert.match(await read(), /Ingevuld door chef .*Akkoord klant ⏳ wacht .*Goedkeuring Chef & Serve ○ later/);
  cookieJar.set("cs_locale", "en");
  const text = await read();
  assert.match(text, /Filled in by chef .*Client approval ⏳ waiting .*Chef & Serve approval ○ later .*Paid out/);
  assert.doesNotMatch(text, /Akkoord klant|Uitbetaald|wacht/);
});

test("an answer, a message and a document from just after midnight carry the new day, in both languages", async () => {
  env.I18N_ENABLED = "true";
  const { user, chef } = await chefLogin();
  const { placement } = await job(chef.id, "2027-07-10", "20:00");
  const at = dutch("2027-07-01", "00:30");
  await db.update(placements).set({ respondedAt: at }).where(eq(placements.id, placement.id));
  await db.insert(placementComments).values({
    placementId: placement.id, authorUserId: user.id, authorKind: "admin", body: "Neem je messen mee",
    visibility: "chef_visible", createdAt: at,
  });
  await db.insert(chefDocuments).values({
    chefId: chef.id, filename: "haccp.pdf", r2Key: "test/haccp.pdf", createdAt: at, expiresAt: new Date("2028-07-01T00:00:00Z"),
  });
  const query = Promise.resolve({});
  const shift = async () =>
    words(await show(await ChefShiftDetailPage({ params: Promise.resolve({ placementId: placement.id }), searchParams: query })));
  const profile = async () => words(await show(await ChefProfilePage({ searchParams: query }), "/chef/profile"));
  assert.match(await shift(), /gereageerd 1-7-2027 .*Neem je messen mee 1-7-2027,? 00:30:00/);
  assert.match(await profile(), /1 jul 2027 · verloopt 1 jul 2028/);
  cookieJar.set("cs_locale", "en");
  assert.match(await shift(), /responded 01\/07\/2027 .*Neem je messen mee 01\/07\/2027,? 00:30:00/);
  assert.match(await profile(), /1 Jul 2027 · expires 1 Jul 2028/);
});

test("the expected earnings name the week of a shift just after midnight on Monday, in both languages", async (t) => {
  env.I18N_ENABLED = "true";
  const { chef } = await chefLogin();
  await job(chef.id, "2027-07-05", "00:30");
  nowIs(t, "2027-07-01", "12:00");
  const earnings = async () => words(await show(await ChefEarningsPage(), "/chef/earnings"));
  assert.match(await earnings(), /week van 5 jul · 1 /);
  cookieJar.set("cs_locale", "en");
  assert.match(await earnings(), /week of 5 Jul · 1 /);
});

test("a document that expires today says so all day, and tomorrow is one day away", async (t) => {
  const { chef } = await chefLogin();
  await db.insert(chefDocuments).values({
    chefId: chef.id, filename: "haccp.pdf", r2Key: "test/haccp.pdf", expiresAt: new Date("2027-07-10T00:00:00Z"),
  });
  const read = async () => words(await show(await ChefDocumentsPage({ searchParams: Promise.resolve({}) })));
  const seen = [];
  for (const [day, time] of [["2027-07-09", "00:30"], ["2027-07-09", "23:30"], ["2027-07-10", "00:30"], ["2027-07-10", "23:30"], ["2027-07-11", "00:30"]] as const) {
    nowIs(t, day, time);
    seen.push((await read()).match(/haccp\.pdf.{0,90}/)?.[0]);
  }
  const says = seen.map((text) => text?.match(/over \d+ dag\w*|verlopen/i)?.[0]);
  assert.deepEqual(says, ["over 1 dag", "over 1 dag", "over 0 dagen", "over 0 dagen", "Verlopen"]);
});

const availability = async (locale: Locale = "nl") => {
  const page = await ChefAvailabilityPage({ searchParams: Promise.resolve({}) });
  return { page, html: await show(<LocaleProvider locale={locale}>{page}</LocaleProvider>) };
};
const saved = async (chefId: string) =>
  (await db.select().from(chefAvailability).where(eq(chefAvailability.chefId, chefId)).orderBy(chefAvailability.date))
    .map((r) => r.date.toISOString().slice(0, 10));

test("just after midnight the calendar is on the new day, wherever the phone is", async (t) => {
  await chefLogin();
  nowIs(t, "2027-07-01", "00:30");
  const screens = [];
  for (const zone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
    process.env.TZ = zone;
    const { html } = await availability();
    assert.match(html, /<button[^>]*aria-label="do 1 juli: Beschikbaar" aria-current="date"[^>]*>1<\/button>/);
    assert.equal(html.match(/aria-current="date"/g)?.length, 1);
    // Monday 28 June is the first day on the calendar, and it has passed.
    assert.match(words(html), /juni 2027 ma di wo do vr za zo 28 29 30 juli 2027/);
    assert.equal(html.match(/title="Verleden"/g)?.length, 3);
    screens.push(html);
  }
  assert.equal(new Set(screens).size, 1);
});

test("the calendar follows the language of the chef", async (t) => {
  env.I18N_ENABLED = "true";
  await chefLogin();
  cookieJar.set("cs_locale", "en");
  nowIs(t, "2027-07-01", "00:30");
  assert.match(words((await availability("en")).html), /June 2027 Mon Tue Wed Thu Fri Sat Sun 28 29 30 July 2027/);
});

test("just after midnight yesterday cannot be changed any more and today can", async (t) => {
  const { chef } = await chefLogin();
  nowIs(t, "2027-07-01", "00:30");
  const { page } = await availability();
  const toggle = actionOf(page, { prop: "toggleDate" }) as unknown as (day: string, blocked: boolean) => Promise<void>;
  const period = actionOf(page, { prop: "setRange" }) as unknown as (from: string, to: string, blocked: boolean) => Promise<void>;
  await toggle("2027-06-30", true);
  assert.deepEqual(await saved(chef.id), []);
  await toggle("2027-07-01", true);
  await period("2027-06-29", "2027-07-02", true);
  assert.deepEqual(await saved(chef.id), ["2027-07-01", "2027-07-02"]);
});

test("the open shifts on a confirmed day are those that start on that Dutch day", async (t) => {
  const { chef } = await chefLogin();
  nowIs(t, "2027-07-01", "00:10");
  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date("2027-07-01T00:00:00Z"), available: true });
  const client = await makeClient();
  for (const [day, time] of [["2027-07-01", "00:30"], ["2027-07-01", "23:30"], ["2027-07-02", "00:30"]] as const) {
    await makeShift({ clientId: client.id, startsAt: dutch(day, time) });
  }
  const says = nl.availability.confirmPayoff.replace("{n}", "2");
  assert.ok(words((await availability()).html).includes(says), says);
});
