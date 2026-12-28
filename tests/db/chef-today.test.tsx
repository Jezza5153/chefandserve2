/** "Vandaag" of a chef, the address to go to, and the amounts on the chef's own pages. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import ChefHoursPage from "@/app/(chef)/chef/hours/page";
import ChefHoursFormPage from "@/app/(chef)/chef/hours/[placementId]/page";
import ChefHomePage from "@/app/(chef)/chef/page";
import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import { GET as chefFeed } from "@/app/chef/calendar.ics/route";
import { chefMyHours } from "@/lib/ai/read-model/chef-self";
import { deriveCalendarToken } from "@/lib/calendar/ics";
import { db } from "@/lib/db/client";
import { shiftHours, shiftHourSurcharges, users } from "@/lib/db/schema";
import { addressOnPage, chefToday, shiftAddress } from "@/lib/domain/chef-today";
import { sendChefConfirmation } from "@/lib/domain/placement-confirmation";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { humanStatus } from "@/lib/hours-labels";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const home = async () => show(await ChefHomePage({ searchParams: Promise.resolve({}) }));

const shiftPage = async (placementId: string) =>
  show(await ChefShiftDetailPage({ params: Promise.resolve({ placementId }), searchParams: Promise.resolve({}) }));

/** The calendar of this chef, the way a phone reads it. */
async function calendar(userId: string) {
  const secret = "a-secret-for-this-test-only-000000";
  await db.update(users).set({ calendarTokenSecret: secret }).where(eq(users.id, userId));
  const token = encodeURIComponent(deriveCalendarToken({ userId, secret }));
  return (await chefFeed(new Request(`https://app.test.invalid/chef/calendar.ics?token=${token}`))).text();
}

async function night(chefId: string, more: { client?: object; shift?: object; placement?: object } = {}) {
  const client = await makeClient(more.client);
  const shift = await makeShift({
    clientId: client.id,
    status: "filled",
    startsAt: dutch("2027-07-09", "22:00"),
    endsAt: dutch("2027-07-10", "06:00"),
    ...more.shift,
  });
  return { client, shift, placement: await makePlacement({ shiftId: shift.id, chefId, ...more.placement }) };
}

function nowIs(t: TestContext, day: string, time: string) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
}

test("a night shift is under today until it ends", async () => {
  const chef = await makeChef();
  const { placement } = await night(chef.id);
  const at = async (day: string, time: string) => (await chefToday(chef.id, dutch(day, time))).map((row) => row.p.id);
  assert.deepEqual(await at("2027-07-08", "23:59"), []);
  assert.deepEqual(await at("2027-07-09", "00:00"), [placement.id]);
  assert.deepEqual(await at("2027-07-10", "01:00"), [placement.id]);
  assert.deepEqual(await at("2027-07-10", "05:59"), [placement.id]);
  assert.deepEqual(await at("2027-07-10", "06:00"), []);
  assert.deepEqual(await at("2027-07-10", "07:00"), []);
});

test("two shifts on one day stand below each other, and a day without one says nothing of a shift", async (t) => {
  const { chef } = await chefLogin();
  const late = await night(chef.id, { client: { companyName: "Hotel Avond" } });
  const early = await night(chef.id, {
    client: { companyName: "Hotel Ochtend" },
    shift: { startsAt: dutch("2027-07-09", "07:00"), endsAt: dutch("2027-07-09", "15:00") },
  });
  assert.deepEqual(
    (await chefToday(chef.id, dutch("2027-07-09", "06:00"))).map((row) => row.p.id),
    [early.placement.id, late.placement.id],
  );
  nowIs(t, "2027-07-09", "06:00");
  assert.match(words(await home()), /Vandaag .*Hotel Ochtend .*07:00 – 15:00.*Hotel Avond .*22:00 – 06:00/);
  nowIs(t, "2027-07-12", "12:00");
  assert.doesNotMatch(await home(), /Hotel Ochtend|Hotel Avond/);
});

test("only the chef's own shifts that go on are under today", async () => {
  const chef = await makeChef();
  for (const status of ["draft", "proposed", "rejected", "cancelled", "no_show"] as const) {
    await night(chef.id, { placement: { status } });
  }
  await night((await makeChef()).id);
  assert.deepEqual(await chefToday(chef.id, dutch("2027-07-09", "23:00")), []);
});

test("the card opens the shift, and the phone and the route work without opening it", async (t) => {
  const { chef } = await chefLogin();
  const { placement } = await night(chef.id, { client: { phone: "020 000 00 00" }, shift: { location: "Dorpsstraat 1", city: "Utrecht" } });
  nowIs(t, "2027-07-10", "01:00");
  const html = (await home()).split("Vandaag")[1]!.split("Actie nodig")[0]!;
  const card = html.match(new RegExp(`<a[^>]*href="/chef/shifts/${placement.id}"[^>]*>(.*?)</a>`))![1]!;
  assert.match(words(card), /22:00 – 06:00 · Sous-chef Dorpsstraat 1, Utrecht/);
  assert.doesNotMatch(card, /tel:|maps\.google/);
  assert.match(html, /<a href="tel:0200000000" class="[^"]*min-h-11/);
  assert.match(html, /<a href="https:\/\/maps\.google\.com\/\?q=Dorpsstraat%201%2C%20Utrecht"[^>]*min-h-11/);
});

test("a chef reads that the office still has to confirm the shift of today", async (t) => {
  const { chef } = await chefLogin();
  const { placement } = await night(chef.id, { placement: { status: "accepted" } });
  nowIs(t, "2027-07-09", "12:00");
  assert.match(await home(), new RegExp(`${placement.id}[\\s\\S]*Kantoor bevestigt deze dienst nog`));
});

test("the address is the place of the shift, else where chefs report at the client", () => {
  const client = { shiftAddress: "Achterom 2", address: "Postbus 1", city: "Utrecht" };
  const none = { shiftAddress: null, address: null, city: null };
  const place = (location: string | null, city: string | null) => ({ location, city });
  for (const [shift, from, address] of [
    [place("Dorpsstraat 1", "Amsterdam"), client, "Dorpsstraat 1, Amsterdam"],
    [place("Dorpsstraat 1, 1000 AA AMSTERDAM", "Amsterdam"), client, "Dorpsstraat 1, 1000 AA AMSTERDAM"],
    // The city of the client says nothing about a shift somewhere else.
    [place("Dorpsstraat 1", null), client, "Dorpsstraat 1"],
    [place(null, null), client, "Achterom 2, Utrecht"],
    [place("  ", null), { ...client, shiftAddress: " " }, "Postbus 1, Utrecht"],
    [place(null, "Amsterdam"), none, "Amsterdam"],
    [place(null, "utrecht"), client, "Achterom 2, utrecht"],
    // The street of the client is not in another town, unless the address says so itself.
    [place(null, "Amsterdam"), client, "Amsterdam, adres nog niet bekend"],
    [place(null, "Amsterdam"), { ...client, shiftAddress: "Dam 1, 1000 AA Amsterdam" }, "Dam 1, 1000 AA Amsterdam"],
    // A town is a whole word: this street is not in Ede by itself.
    [place("Breedestraat 5", "Ede"), client, "Breedestraat 5, Ede"],
    [place(null, "Ede"), { ...client, shiftAddress: "Breedestraat 5" }, "Ede, adres nog niet bekend"],
    [place(null, null), { ...client, shiftAddress: "Breedestraat 5", city: "Ede" }, "Breedestraat 5, Ede"],
    [place("Plein 3, Bergen op Zoom", "Bergen op Zoom"), client, "Plein 3, Bergen op Zoom"],
    // Two names, one town.
    [place(null, "Den Haag"), { ...client, city: "'s-Gravenhage" }, "Achterom 2, Den Haag"],
    [place(null, "'s-Hertogenbosch"), { ...client, city: "Den Bosch" }, "Achterom 2, 's-Hertogenbosch"],
    [place("Dorpsstraat 1, 's-Gravenhage", "Den Haag"), client, "Dorpsstraat 1, 's-Gravenhage"],
    // Nobody knows in which town the street of this client is.
    [place(null, "Amsterdam"), { ...client, city: null }, "Amsterdam, adres nog niet bekend"],
    [place(null, null), none, null],
    // Typed on several lines: a card, a route and a calendar need one.
    [place("Dorpsstraat 1\r\n1000 AA Amsterdam", null), client, "Dorpsstraat 1, 1000 AA Amsterdam"],
    [place(null, null), { ...none, shiftAddress: "Achterom 2,\n\nUtrecht\n" }, "Achterom 2, Utrecht"],
  ] as const) {
    assert.equal(shiftAddress(shift, from), address);
  }
});

test("a shift without a place shows the address of the client on the card, on its page and in the calendar", async (t) => {
  const { user, chef } = await chefLogin();
  const { placement } = await night(chef.id, { client: { shiftAddress: "Achterom 2", city: "Utrecht" } });
  nowIs(t, "2027-07-09", "12:00");
  assert.match(words(await home()), /Achterom 2, Utrecht/);
  const html = await shiftPage(placement.id);
  assert.match(words(html), /Locatie Achterom 2, Utrecht/);
  assert.match(html, /maps\.google\.com\/\?q=Achterom%202%2C%20Utrecht/);
  assert.match(await calendar(user.id), /LOCATION:Achterom 2\\, Utrecht/);
});

test("a shift in another town without an address: the chef reads that it is not known yet, never the street of the client", async (t) => {
  const { user, chef } = await chefLogin();
  const { placement } = await night(chef.id, { client: { shiftAddress: "Achterom 2", city: "Utrecht" }, shift: { location: null, city: "Amsterdam" } });
  nowIs(t, "2027-07-09", "12:00");
  await sendChefConfirmation(placement.id);
  const places = [words(await home()), words(await shiftPage(placement.id)), words(mails[0]!.html), (await calendar(user.id)).replaceAll("\\,", ",")];
  for (const text of places) {
    assert.match(text, /Amsterdam, adres nog niet bekend/);
    assert.doesNotMatch(text, /Achterom/);
  }
  // A route to a sentence leads nowhere.
  for (const page of [await home(), await shiftPage(placement.id)]) assert.doesNotMatch(page, /maps\.google/);
});

test("the address on a page: in the chef's own language, with a route only when there is one", () => {
  const read = (address: string | null) => addressOnPage(address, "address not known yet");
  assert.deepEqual(read("Amsterdam, adres nog niet bekend"), { text: "Amsterdam, address not known yet", map: null });
  assert.equal(read("Achterom 2, Utrecht")?.text, "Achterom 2, Utrecht");
  assert.match(String(read("Achterom 2, Utrecht")?.map), /Achterom/);
});

/** Hours of 224 euro with a surcharge of 26.37 for the chef and 42.38 for the client. */
async function hoursWithSurcharge(chefId: string, status: typeof shiftHours.$inferSelect.status) {
  const { client, shift, placement } = await night(chefId, { placement: { status: "completed" } });
  const hours = await makeHours({ placementId: placement.id, shiftId: shift.id, chefId, clientId: client.id, status });
  await db.insert(shiftHourSurcharges).values({
    shiftHoursId: hours.id, ruleCode: "night", label: "Nachttoeslag", minutes: 113,
    clientPctBps: 5000, chefPctBps: 5000, baseClientRateCents: 4500, baseChefRateCents: 2800,
    clientAmountCents: 4238, chefAmountCents: 2637,
  });
  return placement;
}

test("a chef reads his pay with the surcharge, the same on the start page, with the hours and from the assistant", async (t) => {
  const { chef } = await chefLogin();
  await hoursWithSurcharge(chef.id, "admin_approved");
  nowIs(t, "2027-07-20", "12:00");
  const pages = words(await home()) + words(await show(await ChefHoursPage(), "/chef/hours"));
  assert.match(pages, /Te ontvangen € 250,37/);
  assert.match(pages, /· € 250,37/);
  assert.doesNotMatch(pages, /224,00|402,38|360,00|42,38/);
  assert.equal((await chefMyHours(chef.id)).money.teOntvangen.replace(/\s/g, " "), "€ 250,37");
});

test("hours that are still on their way count with the surcharge too, on the start page", async (t) => {
  const { chef } = await chefLogin();
  await hoursWithSurcharge(chef.id, "submitted");
  await hoursWithSurcharge(chef.id, "admin_rejected");
  nowIs(t, "2027-07-20", "12:00");
  assert.match(words(await home()), /In controle € 250,37 .*Afgekeurd € 250,37/);
});

test("hours without a rate say so, instead of an amount of nothing", async (t) => {
  const { chef } = await chefLogin();
  const { client, shift, placement } = await night(chef.id, { placement: { status: "completed" } });
  await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status: "submitted", chefRateCents: 0 });
  nowIs(t, "2027-07-20", "12:00");
  const list = words(await show(await ChefHoursPage(), "/chef/hours"));
  assert.match(list, /tarief nog niet bekend/);
  assert.doesNotMatch(list, /€/);
});

test("a chef reads who has to do something with the hours, in his own language", async (t) => {
  t.after(() => void (env.I18N_ENABLED = undefined));
  const { chef } = await chefLogin();
  const placement = await hoursWithSurcharge(chef.id, "submitted");
  const list = async () => words(await show(await ChefHoursPage(), "/chef/hours"));
  const one = async () =>
    words(
      await show(
        await ChefHoursFormPage({ params: Promise.resolve({ placementId: placement.id }), searchParams: Promise.resolve({}) }),
        "/chef/hours/1",
      ),
    );
  for (const text of [await list(), await one()]) assert.match(text, /Wacht op de klant/);

  env.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  for (const text of [await list(), await one()]) assert.match(text, /Waiting for the client/);
  assert.match(await one(), /Waiting for the client\. /);
  await db.update(shiftHours).set({ status: "client_rejected" }).where(eq(shiftHours.placementId, placement.id));
  assert.match(await list(), /The client sent your hours back\. Adjust them and submit again/);

  await db.update(shiftHours).set({ status: "exported" }).where(eq(shiftHours.placementId, placement.id));
  nowIs(t, "2027-07-20", "12:00");
  assert.match(await list(), /Passed on for payment/);
  cookieJar.set("cs_locale", "nl");
  assert.match(await list(), /Doorgezet voor uitbetaling/);
});

test("the office keeps its own words for hours, and nobody else reads them", () => {
  assert.equal(humanStatus("submitted"), "Wacht op klant");
  assert.match(humanStatus("exported"), /payroll/);
  for (const viewer of ["chef", "klant"] as const) {
    assert.doesNotMatch(humanStatus("exported", viewer), /payroll|xporteerd/);
    assert.notEqual(humanStatus("submitted", viewer), humanStatus("submitted"));
  }
  // A client reads about himself.
  assert.equal(humanStatus("client_signed", "klant"), "Door jou akkoord");
  assert.equal(humanStatus("client_rejected", "klant"), "Door jou teruggegeven");
});
