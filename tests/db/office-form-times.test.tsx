/** What the office types in a form is Dutch time, on a server that runs in UTC. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import AgendaPage from "@/app/(admin)/admin/business/agenda/page";
import HoursPage from "@/app/(admin)/admin/business/hours/[id]/page";
import DashboardPage from "@/app/(admin)/admin/business/page";
import NewShiftPage from "@/app/(admin)/admin/business/shifts/new/page";
import SpoedPage from "@/app/(admin)/admin/business/spoed/page";
import { db } from "@/lib/db/client";
import { agendaEvents, shiftHours, shifts } from "@/lib/db/schema";
import { createAgendaEvent } from "@/lib/domain/agenda-events";
import { dutchInputValue, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeClient, makeHours, makeJob, redirectOf, signIn } from "../_support/factories";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const search = Promise.resolve({});

const filled = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
};

/** Send a form: the sentence it answers with, or where it goes after saving. */
const send = (page: unknown, form: { button: string } | { prop: string }, fields: Record<string, string>) => {
  const action = actionOf(page, form) as unknown as (was: null, form: FormData) => Promise<string>;
  return action(null, filled(fields)).catch((e) => redirectOf(Promise.reject(e)));
};

/* ----- a new shift --------------------------------------------------------- */

const newShift = async (startsAt: string, endsAt: string) =>
  send(await NewShiftPage({ searchParams: search }), { button: "Shift opslaan" }, {
    clientId: (await makeClient()).id, roleNeeded: "sous_chef", headcount: "1", startsAt, endsAt,
  });

test("a new shift is saved at the Dutch time that was typed, also in the nights the clock changes", async () => {
  await signIn({ role: "owner" });
  for (const [startsAt, endsAt] of [
    ["2027-07-10T17:00", "2027-07-11T01:00"],
    ["2027-01-16T17:00", "2027-01-17T01:00"],
    ["2027-03-27T23:00", "2027-03-28T07:00"],
    ["2027-10-30T23:00", "2027-10-31T07:00"],
  ] as const) {
    const id = (await newShift(startsAt, endsAt)).match(/shifts\/([^?]+)\?ok=created$/)![1]!;
    const [saved] = await db.select().from(shifts).where(eq(shifts.id, id));
    assert.deepEqual([dutchInputValue(saved!.startsAt), dutchInputValue(saved!.endsAt)], [startsAt, endsAt]);
  }
});

test("a new shift that cannot be saved gets a sentence that says why", async () => {
  await signIn({ role: "owner" });
  assert.match(await newShift("2027-03-28T02:30", "2027-03-28T10:00"), /^Starttijd: 02:30 bestaat niet op 28 maart/);
  assert.match(await newShift("2027-03-27T18:00", "2027-03-28T02:15"), /^Eindtijd: 02:15 bestaat niet op 28 maart/);
  assert.equal(await newShift("2027-03-27T18:00", ""), "Eindtijd: vul een datum en een tijd in.");
  assert.equal(await newShift("2027-03-27T18:00", "2027-03-27T10:00"), "Eindtijd moet na de starttijd liggen.");
  assert.equal((await db.select().from(shifts)).length, 0);
});

test("a new shift keeps the order number of the client on one line, and refuses one that is too long", async () => {
  await signIn({ role: "owner" });
  const page = await NewShiftPage({ searchParams: search });
  const fields = {
    clientId: (await makeClient()).id, roleNeeded: "sous_chef", headcount: "1",
    startsAt: "2027-07-10T17:00", endsAt: "2027-07-11T01:00",
  };
  const save = (clientReference: string) => send(page, { button: "Shift opslaan" }, { ...fields, clientReference });
  assert.match(await save("9".repeat(61)), /^Ordernummer klant: dit is te lang\. Het mag hooguit 60 tekens zijn/);
  assert.match(await save("  PO  77 "), /ok=created$/);
  assert.deepEqual((await db.select().from(shifts)).map((s) => s.clientReference), ["PO 77"]);
});

/* ----- correcting hours ---------------------------------------------------- */

async function workedHours(startedAt: Date, endedAt: Date) {
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: startedAt, endsAt: endedAt } });
  const hours = await makeHours({
    clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id,
    startedAt, endedAt, status: "client_signed",
  });
  const page = () => HoursPage({ params: Promise.resolve({ id: hours.id }), searchParams: search });
  const correct = async (fields: Record<string, string>) =>
    send(await page(), { prop: "editAction" }, { hoursId: hours.id, breakMinutes: "0", reason: "De klant belde", ...fields });
  const saved = async () => (await db.select().from(shiftHours).where(eq(shiftHours.id, hours.id)))[0]!;
  const answer = (code: string) => `/admin/business/hours/${hours.id}?ok=${code}`;
  return { page, correct, saved, answer };
}

test("hours open in Dutch time, and saving them unchanged changes nothing", async () => {
  await signIn({ role: "owner" });
  const start = dutch("2026-07-11", "17:00");
  const { page, correct, saved, answer } = await workedHours(start, dutch("2026-07-12", "00:30"));
  const html = words(await show(await page(), "/admin/business/hours"));
  assert.match(html, /zaterdag 11 juli ·/);
  assert.match(html, /Gepland 17:00 – 00:30 Ingevuld 17:00 – 00:30/);

  assert.equal(await correct({ startedAt: "2026-07-11T17:00", endedAt: "2026-07-12T00:30" }), answer("edited"));
  assert.equal((await saved()).startedAt.getTime(), start.getTime());
  // The client signed for other times.
  assert.equal(await correct({ startedAt: "2026-07-11T17:00", endedAt: "2026-07-12T01:30" }), answer("sign-again"));
  assert.equal(dutchInputValue((await saved()).endedAt), "2026-07-12T01:30");
  assert.equal((await saved()).workedMinutes, 510);
});

test("from eleven to seven is an hour shorter or longer in the nights the clock changes", async () => {
  await signIn({ role: "owner" });
  for (const [day, next, minutes] of [
    ["2026-03-28", "2026-03-29", 420],
    ["2026-07-11", "2026-07-12", 480],
    ["2026-10-24", "2026-10-25", 540],
  ] as const) {
    const { page, correct, saved, answer } = await workedHours(dutch(day, "22:00"), dutch(next, "06:00"));
    const typed = { startedAt: `${day}T23:00`, endedAt: `${next}T07:00` };
    for (const [time, code] of [["first", "sign-again"], ["again", "edited"]] as const) {
      assert.equal(await correct(typed), answer(code));
      const hours = await saved();
      assert.deepEqual([dutchInputValue(hours.startedAt), dutchInputValue(hours.endedAt)], [typed.startedAt, typed.endedAt], time);
      assert.equal(hours.workedMinutes, minutes, `${day}, ${time}`);
      assert.match(words(await show(await page(), "/admin/business/hours")), /Ingevuld 23:00 – 07:00/);
    }
  }
});

test("a shift that ended in the hour that comes twice keeps its length when only the break changes", async () => {
  await signIn({ role: "owner" });
  // 02:30 for the second time: seven and a half hours after 20:00.
  const { correct, saved } = await workedHours(dutch("2026-10-24", "20:00"), new Date("2026-10-25T01:30:00Z"));
  await correct({ startedAt: "2026-10-24T20:00", endedAt: "2026-10-25T02:30", breakMinutes: "30" });
  assert.equal((await saved()).workedMinutes, 420);
});

test("corrected hours that cannot be saved get a sentence, and stay as they were", async () => {
  await signIn({ role: "owner" });
  const { correct, saved } = await workedHours(dutch("2026-03-28", "18:00"), dutch("2026-03-29", "01:00"));
  const before = await saved();
  assert.match(await correct({ startedAt: "2026-03-28T18:00", endedAt: "2026-03-29T02:30" }), /^Einde: 02:30 bestaat niet op 29 maart/);
  assert.equal(await correct({ startedAt: "2026-03-28T18:00", endedAt: "2026-03-28T17:00" }), "Het einde moet ná het begin liggen.");
  assert.deepEqual(await saved(), before);
});

/* ----- an emergency shift -------------------------------------------------- */

async function emergency(date: string, startTime: string, endTime: string) {
  const clientId = (await makeClient({ status: "active" })).id;
  return send(await SpoedPage(), { button: "Maak spoeddienst" }, { clientId, roleNeeded: "sous_chef", date, startTime, endTime });
}

test("an emergency shift has the typed hours, also on the days the clock changes", async () => {
  await signIn({ role: "owner" });
  for (const [date, from, to, start, end] of [
    ["2027-07-10", "16:00", "23:00", "2027-07-10T16:00", "2027-07-10T23:00"],
    ["2027-03-28", "16:00", "23:00", "2027-03-28T16:00", "2027-03-28T23:00"],
    ["2027-10-31", "16:00", "23:00", "2027-10-31T16:00", "2027-10-31T23:00"],
    ["2027-03-27", "18:00", "04:00", "2027-03-27T18:00", "2027-03-28T04:00"],
    ["2027-10-30", "18:00", "04:00", "2027-10-30T18:00", "2027-10-31T04:00"],
    ["2027-03-27", "23:00", "07:00", "2027-03-27T23:00", "2027-03-28T07:00"],
    ["2027-10-30", "23:00", "07:00", "2027-10-30T23:00", "2027-10-31T07:00"],
  ] as const) {
    const id = new URL(await emergency(date, from, to), "https://x.test").searchParams.get("shiftId")!;
    const [saved] = await db.select().from(shifts).where(eq(shifts.id, id));
    assert.deepEqual([dutchInputValue(saved!.startsAt), dutchInputValue(saved!.endsAt)], [start, end]);
  }
});

test("an emergency shift that cannot be saved gets a sentence", async () => {
  await signIn({ role: "owner" });
  assert.match(await emergency("2027-03-27", "18:00", "02:30"), /^Tot: 02:30 bestaat niet op 28 maart/);
  assert.equal(await emergency("", "18:00", "23:00"), "Van: vul een datum en een tijd in.");
  assert.equal((await db.select().from(shifts)).length, 0);
});

/* ----- the agenda ---------------------------------------------------------- */

test("an appointment is saved at the Dutch time that was typed", async () => {
  await signIn({ role: "owner" });
  const add = async (fields: Record<string, string>) =>
    send(await AgendaPage({ searchParams: search }), { button: "Afspraak opslaan" }, { type: "intake_call", title: "Intake", ...fields });
  assert.match(await add({ startsAt: "2027-07-10T09:30", endsAt: "2027-07-10T10:30" }), /done=agenda-aangemaakt/);
  const [saved] = await db.select().from(agendaEvents);
  assert.deepEqual([dutchInputValue(saved!.startsAt), dutchInputValue(saved!.endsAt!)], ["2027-07-10T09:30", "2027-07-10T10:30"]);

  assert.match(await add({ startsAt: "2027-07-10T09:30" }), /done=agenda-aangemaakt/, "the end may stay empty");
  assert.match(await add({ startsAt: "2027-03-28T02:30" }), /^Wanneer: 02:30 bestaat niet op 28 maart/);
  assert.match(await add({ startsAt: "2027-03-28T01:30", endsAt: "2027-03-28T02:30" }), /^Tot: 02:30 bestaat niet op 28 maart/);
  for (const endsAt of ["2027-07-10T09:30", "2027-07-10T08:00", "2027-07-09T10:30"]) {
    assert.equal(await add({ startsAt: "2027-07-10T09:30", endsAt }), "Tot: kies een tijd na het begin, of laat dit veld leeg.");
  }
  assert.equal((await db.select().from(agendaEvents)).length, 2);
});

test("an appointment that ends before it begins is saved by nobody, whoever makes it", async () => {
  const { id: createdBy } = await signIn({ role: "owner" });
  const make = (end?: string) =>
    createAgendaEvent({
      type: "intake_call",
      title: "Intake",
      startsAt: dutch("2027-07-10", "09:30"),
      endsAt: end ? dutch("2027-07-10", end) : null,
      createdBy,
    });
  for (const end of ["09:30", "08:00"]) await assert.rejects(make(end), /eindtijd na het begin/);
  assert.equal((await db.select().from(agendaEvents)).length, 0);
  await make("10:00");
  await make();
  assert.equal((await db.select().from(agendaEvents)).length, 2);
});

test("a promise lands at nine in the morning, also on the day the clock changes", async () => {
  await signIn({ role: "owner" });
  for (const date of ["2027-07-10", "2027-03-28", "2027-10-31"]) {
    const add = actionOf(await DashboardPage({ searchParams: search }), { button: "Vastleggen" });
    await redirectOf(add(filled({ title: "Vrij houden", date })));
  }
  const saved = await db.select().from(agendaEvents);
  assert.deepEqual(saved.map((e) => dutchInputValue(e.startsAt)).sort(), ["2027-03-28T09:00", "2027-07-10T09:00", "2027-10-31T09:00"]);
});
