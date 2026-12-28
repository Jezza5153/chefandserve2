/** Hours in one tap, "Precies volgens planning", and the way out of a shift on the first page of a chef. */
import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { AsPlannedForm } from "@/app/(chef)/chef/hours/[placementId]/AsPlannedForm";
import ChefHoursFormPage from "@/app/(chef)/chef/hours/[placementId]/page";
import ChefHomePage from "@/app/(chef)/chef/page";
import { db } from "@/lib/db/client";
import { auditLog, chefEvents, integrationOutbox, notifications, shiftHours } from "@/lib/db/schema";
import { submitHours } from "@/lib/domain/hours";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { getDict } from "@/lib/i18n/get-dict";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeClient, makePlacement, makeShift, redirectOf } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";
import { actionOn, form, makeWorkedJob } from "./_hours";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => {
  delete flags.I18N_ENABLED;
  cookieJar.clear();
});

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
function nowIs(t: TestContext, day: string, time: string) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
}

type Query = Record<string, string>;
const load = (placementId: string, query: Query = {}) =>
  ChefHoursFormPage({ params: Promise.resolve({ placementId }), searchParams: Promise.resolve(query) });
const page = async (placementId: string, query: Query = {}) =>
  show(<LocaleProvider locale={flags.I18N_ENABLED ? "en" : "nl"}>{await load(placementId, query)}</LocaleProvider>);
/** The button of one of the two forms. The quick one is also told what it answered before. */
async function button(placementId: string, name: "submitAsPlanned" | "submitHours") {
  const action = actionOn(await load(placementId), name);
  return (data: FormData) => (name === "submitAsPlanned" ? action(null, data) : action(data));
}
const queryOf = (address: string): Query => Object.fromEntries(new URL(address, "https://x.test").searchParams);
const alertOn = (html: string) => words(/<p role="alert"[^>]*>(.*?)<\/p>/s.exec(html)?.[1] ?? "").trim();
const saved = async (id: string) => (await db.select().from(shiftHours).where(eq(shiftHours.id, id)))[0]!;

/** Monday 12 October 2026 from 10:00 to 18:00, with a client and a chef who can both log in. */
async function worked(hours: Parameters<typeof makeWorkedJob>[0] = {}) {
  const job = await makeWorkedJob({ status: "draft", ...hours });
  const client = await job.asClient();
  const chef = await job.asChef();
  return { ...job, clientUser: client, chefUser: chef };
}
/** How often others heard of these hours. */
async function told(hoursId: string, clientUserId: string) {
  const events = (await db.select().from(integrationOutbox)).filter((e) => e.entityId === hoursId && e.eventType === "hours.submitted");
  const bells = (await db.select().from(notifications)).filter((n) => n.userId === clientUserId && n.type === "hours_to_sign");
  const log = (await db.select().from(auditLog)).filter((a) => a.action === "shift_hours.submit" && a.resourceId === hoursId);
  const signals = (await db.select().from(chefEvents)).filter((e) => e.eventType === "hours_submitted" && e.entityId === hoursId);
  return { mails: mails.length, events: events.length, bells: bells.length, log: log.length, signals: signals.length };
}
const ONCE = { mails: 1, events: 1, bells: 1, log: 1, signals: 1 };
const NEVER = { mails: 0, events: 0, bells: 0, log: 0, signals: 0 };

for (const [chosen, minutes] of [["0", 480], ["30", 450], ["60", 420]] as const) {
  test(`hours as planned go to the client in one tap, with a break of ${chosen} minutes`, async () => {
    const job = await worked();
    const html = await page(job.placement.id);
    assert.match(words(html), /Gewerkt van 10:00 tot 18:00, zoals gepland\? .*Hoe lang was je pauze\? Geen 30 min 60 min Precies volgens planning/);
    // The chef says how long the break was: nothing is filled in for him.
    const radios = [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(([all]) => all);
    assert.equal(radios.length, 3);
    for (const radio of radios) assert.ok(radio.includes("required") && !radio.includes("checked"), radio);

    const send = await button(job.placement.id, "submitAsPlanned");
    // Times that come along are not the plan.
    const data = form({ placementId: job.placement.id, breakMinutes: chosen, startedAt: "2026-10-12T06:00", endedAt: "2026-10-12T23:00" });
    assert.equal(await redirectOf(send(data)), "/chef/hours?ok=submitted");
    const row = await saved(job.hours.id);
    assert.deepEqual(
      [row.status, row.startedAt, row.endedAt, row.breakMinutes, row.workedMinutes],
      ["submitted", job.shift.startsAt, job.shift.endsAt, Number(chosen), minutes],
    );
    assert.deepEqual(await told(job.hours.id, job.clientUser.id), ONCE);
  });
}

test("without a break nothing is sent, and the chef reads what to choose", async () => {
  const job = await worked();
  const send = await button(job.placement.id, "submitAsPlanned");
  const without: Record<string, string>[] = [{}, { breakMinutes: "" }, { breakMinutes: "-30" }, { breakMinutes: "45" }];
  for (const fields of without) {
    const back = await redirectOf(send(form({ placementId: job.placement.id, ...fields })));
    assert.equal(alertOn(await page(job.placement.id, queryOf(back))), "Je uren zijn niet verstuurd: kies eerst hoe lang je pauze was.");
  }
  assert.equal((await saved(job.hours.id)).status, "draft");
  assert.deepEqual(await told(job.hours.id, job.clientUser.id), NEVER);
});

test("a double tap sends the hours once, from either form", async () => {
  for (const name of ["submitAsPlanned", "submitHours"] as const) {
    const job = await worked();
    mails.length = 0;
    const send = await button(job.placement.id, name);
    const data = () => form({ placementId: job.placement.id, breakMinutes: "30", startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00" });
    const answers = await Promise.all([redirectOf(send(data())), redirectOf(send(data()))]);
    assert.deepEqual(answers.map((a) => a.split(/[&?]/)[1]).sort(), ["error=stale", "ok=submitted"], name);
    assert.deepEqual(await told(job.hours.id, job.clientUser.id), ONCE, name);
  }
});

test("hours of a shift that has not ended are refused, and nobody hears of them", async (t) => {
  const job = await worked();
  const hours = {
    chefUserId: job.chefUser.id, placementId: job.placement.id, breakMinutes: 0, notes: null,
    startedAt: job.shift.startsAt, endedAt: job.shift.endsAt,
  };
  nowIs(t, "2026-10-12", "17:59");
  assert.doesNotMatch(words(await page(job.placement.id)), /Precies volgens planning/);
  assert.deepEqual(await submitHours(hours), { ok: false, reason: "not-ended" });
  // Also with an end that has passed.
  assert.deepEqual(await submitHours({ ...hours, endedAt: dutch("2026-10-12", "15:00") }), { ok: false, reason: "not-ended" });
  const typed = form({ placementId: job.placement.id, startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00", breakMinutes: "0" });
  const back = await redirectOf((await button(job.placement.id, "submitHours"))(typed));
  assert.equal(alertOn(await page(job.placement.id, queryOf(back))), "Je uren zijn niet verstuurd: je dienst is nog niet voorbij. Stuur ze in als je klaar bent.");
  assert.equal((await saved(job.hours.id)).status, "draft");
  assert.deepEqual(await told(job.hours.id, job.clientUser.id), NEVER);

  nowIs(t, "2026-10-12", "18:00");
  assert.match(words(await page(job.placement.id)), /Precies volgens planning/);
  // Somebody who works longer sends the hours when he is done.
  assert.deepEqual(await submitHours({ ...hours, endedAt: dutch("2026-10-12", "19:00") }), { ok: false, reason: "not-ended" });
  assert.deepEqual(await submitHours(hours), { ok: true });
});

test("a chef only sends the own hours", async () => {
  const theirs = await worked();
  const mine = await worked();
  const data = () => form({ placementId: theirs.placement.id, breakMinutes: "0", startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00" });
  for (const name of ["submitAsPlanned", "submitHours"] as const) {
    assert.equal(await redirectOf((await button(mine.placement.id, name))(data())), "/chef/hours");
  }
  const sent = await submitHours({
    chefUserId: mine.chefUser.id, placementId: theirs.placement.id, startedAt: theirs.shift.startsAt, endedAt: theirs.shift.endsAt,
    breakMinutes: 0, notes: null,
  });
  assert.deepEqual(sent, { ok: false, reason: "not-found" });
  assert.equal((await saved(theirs.hours.id)).status, "draft");
});

test("hours that came back are filled in again, not sent as planned", async () => {
  const job = await worked({ status: "client_rejected", clientNotes: "Je was er tot vijf uur" });
  const html = await page(job.placement.id);
  assert.match(words(html), /Pas je uren aan en dien opnieuw in/);
  assert.doesNotMatch(words(html), /Precies volgens planning/);
  assert.match(html, /name="startedAt"/);
});

test("a chef who reads English gets the same button in English", async () => {
  const job = await worked();
  flags.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  const html = await page(job.placement.id);
  assert.match(words(html), /Worked from 10:00 to 18:00, as planned\? .*How long was your break\? None 30 min 60 min Exactly as planned/);
  assert.equal(alertOn(await page(job.placement.id, { error: "no-break", planned: "1" })), "Your hours were not sent: first choose how long your break was.");
  assert.match(alertOn(await page(job.placement.id, { error: "not-ended" })), /^Your hours were not sent: your shift is not over yet/);
});

/* ---------- not coming, or late ---------- */

const home = async () => show(await ChefHomePage({ searchParams: Promise.resolve({}) }));

async function booked(day: string, time: string) {
  const { chef } = await chefLogin({ onboardingStatus: "submitted" });
  const client = await makeClient({ companyName: "Hotel Noord", phone: "0200000000" });
  const shift = await makeShift({ clientId: client.id, status: "filled", startsAt: dutch(day, time) });
  return makePlacement({ shiftId: shift.id, chefId: chef.id });
}
/** What opens under "Ik kan niet of ben te laat". */
const behind = (html: string, button: string) =>
  [...html.matchAll(/<details[^>]*><summary[^>]*>(.*?)<\/summary>(.*?)<\/details>/gs)].find((m) => words(m[1]!).trim() === button)?.[2];

test("within a day of the shift the number of the office comes first, then the way to cancel", async (t) => {
  const placement = await booked("2027-01-08", "10:00");
  // The evening before, on the day itself and when it has begun.
  for (const [day, time] of [["2027-01-07", "20:00"], ["2027-01-08", "08:00"], ["2027-01-08", "11:00"]] as const) {
    nowIs(t, day, time);
    const inside = behind(await home(), "Ik kan niet of ben te laat");
    assert.ok(inside, `${day} ${time}`);
    const links = [...inside.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(links, [`tel:${site.phone}`, `/chef/shifts/${placement.id}#afzeggen`]);
    assert.match(words(inside), /^ ?Laat het meteen aan kantoor weten\. Bel \+31.*Ben je alleen te laat\? .*Ik kan niet: naar het afzeggen/);
    // What somebody has is nobody's business here.
    assert.doesNotMatch(words(inside), /ziek|reden|waarom/i);
  }
  nowIs(t, "2027-01-08", "18:00");
  assert.doesNotMatch(await home(), /Ik kan niet of ben te laat/);
});

test("longer before the shift the button goes straight to cancelling", async (t) => {
  const placement = await booked("2027-01-08", "10:00");
  nowIs(t, "2027-01-05", "12:00");
  const html = await home();
  assert.match(html, new RegExp(`<a[^>]*href="/chef/shifts/${placement.id}#afzeggen"[^>]*>Ik kan niet of ben te laat</a>`));
  assert.equal(behind(html, "Ik kan niet of ben te laat"), undefined);
});

test("the way out of a shift is there in English too", async (t) => {
  await booked("2027-01-08", "10:00");
  nowIs(t, "2027-01-08", "08:00");
  flags.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  const text = words(behind(await home(), "I can&#x27;t make it or I&#x27;m late") ?? "");
  assert.match(text, /Tell the office right away\. Call \+31.*Are you only late\?/);
});

test("with the shift of today behind you, the next one has the way out", async (t) => {
  const today = await booked("2027-01-06", "07:00");
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, status: "filled", startsAt: dutch("2027-01-07", "07:00") });
  const next = await makePlacement({ shiftId: shift.id, chefId: today.chefId });
  const wayOut = async () => [...(await home()).matchAll(/\/chef\/shifts\/([\w-]+)#afzeggen/g)].map((m) => m[1]);
  nowIs(t, "2027-01-06", "14:59");
  assert.deepEqual(await wayOut(), [today.id]);
  nowIs(t, "2027-01-06", "15:00");
  assert.deepEqual(await wayOut(), [next.id]);
});

/* ---------- without script ---------- */

test("the hours as planned can also be sent by a browser without script", async () => {
  // A server action as the page hands it over: it says itself to which address the form goes.
  const action = Object.assign(async () => null, {
    $$FORM_ACTION: (name: string) => ({ name, method: "POST", encType: "multipart/form-data", data: new FormData() }),
  });
  action.bind = (() => action) as never;
  const html = await show(
    <AsPlannedForm
      t={getDict("nl")}
      placementId="p"
      start={dutch("2027-01-06", "10:00")}
      end={dutch("2027-01-06", "18:00")}
      action={action}
      errorMsg={null}
    />,
  );
  assert.match(/<form[^>]*>/.exec(html)![0], /method="POST"/);
  assert.doesNotMatch(html, /javascript:/);
});

/* ---------- hours that came back, and times that cannot be ---------- */

test("hours that came back and are sent again wait for a signature like new ones, with the note of the chef", async () => {
  const stamp = dutch("2026-10-13", "09:00");
  const job = await worked({ status: "client_rejected", clientRejectedAt: stamp, adminRejectedAt: stamp });
  const send = await button(job.placement.id, "submitHours");
  const data = form({
    placementId: job.placement.id, startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T17:00", breakMinutes: "30", chefNotes: " Keuken eerder dicht ",
  });
  assert.equal(await redirectOf(send(data)), "/chef/hours?ok=submitted");
  const row = await saved(job.hours.id);
  assert.deepEqual(
    [row.status, row.workedMinutes, row.chefNotes, row.clientRejectedAt, row.adminRejectedAt],
    ["submitted", 390, "Keuken eerder dicht", null, null],
  );
  assert.deepEqual(await told(job.hours.id, job.clientUser.id), ONCE);
});

test("an end before the start, or a break as long as the work, is not sent", async () => {
  const job = await worked();
  const at = (from: string, to: string, breakMinutes: number) =>
    submitHours({
      chefUserId: job.chefUser.id, placementId: job.placement.id, notes: null, breakMinutes,
      startedAt: dutch("2026-10-12", from), endedAt: dutch("2026-10-12", to),
    });
  assert.deepEqual(await at("18:00", "10:00", 0), { ok: false, reason: "bad-times" });
  assert.deepEqual(await at("10:00", "10:00", 0), { ok: false, reason: "bad-times" });
  assert.deepEqual(await at("10:00", "11:00", 60), { ok: false, reason: "break-too-long" });
  assert.equal((await saved(job.hours.id)).status, "draft");
  assert.deepEqual(await told(job.hours.id, job.clientUser.id), NEVER);
});

test("a screen reader hears one message, at the form that was sent", async () => {
  const job = await worked();
  for (const query of [{ error: "no-break", planned: "1" }, { error: "break-too-long" }] as Query[]) {
    const html = await page(job.placement.id, query);
    assert.equal(html.match(/role="alert"/g)?.length, 1, query.error);
    const quick = html.indexOf("Precies volgens planning");
    assert.equal(html.indexOf('role="alert"') < quick, query.planned === "1", query.error);
  }
});
