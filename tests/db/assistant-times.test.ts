/** Times the assistant reads out and times it is given are times on a Dutch clock. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { prepareAction } from "@/lib/ai/runtime/action-card";
import { db } from "@/lib/db/client";
import { agendaEvents, auditLog, chefAvailability, chefs, clientShiftChangeRequests, contactLogs, ratings, shifts } from "@/lib/db/schema";
import { formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makeShift } from "../_support/factories";
import { actor, ask, refusal, tools } from "./_tools";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;

/** Summer and winter, and a shift that starts just after midnight: in UTC that is the day before. */
const START = dutch("2099-07-04", "00:30");

/** Stand still at a Dutch time, without stopping the timers of the database. */
function at(t: TestContext, day: string, time: string) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
}

test("a shift, a signature and a note are read out in Dutch time", async () => {
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: START } });
  const hours = await makeHours({
    clientId: client.id,
    chefId: chef.id,
    shiftId: shift.id,
    placementId: placement.id,
    status: "client_signed",
    startedAt: START,
    clientSignedAt: dutch("2099-07-04", "23:45"),
  });
  await db.insert(clientShiftChangeRequests).values({ shiftId: shift.id, clientId: client.id, kind: "change", reason: "Later", createdAt: dutch("2099-07-01", "00:10") });
  await db.insert(contactLogs).values({ targetType: "chef", targetId: chef.id, channel: "phone", note: "Gebeld", createdAt: dutch("2099-01-05", "00:15") });
  await db.insert(ratings).values({ placementId: placement.id, chefId: chef.id, clientId: client.id, stars: 5, createdAt: dutch("2099-01-05", "00:15") });
  await db.insert(auditLog).values({ action: "shifts.update", resource: "shifts", resourceId: shift.id, createdAt: dutch("2099-01-05", "00:15") });
  const ctx = await actor();

  type Row = Record<string, string>;
  const found = await ask<{ shifts: Row[] }>("shifts.find", {}, ctx);
  assert.equal(found.data.shifts[0]!.startsAt, "za 4 jul 2099, 00:30");
  const detail = await ask<Row>("shifts.detail", { shiftId: shift.id }, ctx);
  assert.equal(detail.data.wanneer, "zaterdag 4 juli · 00:30–08:30");
  const row = await ask<Row>("hours.detail", { hoursId: hours.id }, ctx);
  assert.equal(row.data.dienst, "za 4 jul · 00:30–08:30");
  assert.match(row.data.werkelijk!, /00:30–08:30/);
  assert.equal(row.data.klantAkkoord, "za 4 jul, 23:45");
  const requests = await ask<{ requests: Row[] }>("clients.shift_requests", {}, ctx);
  assert.match(requests.data.requests[0]!.dienst!, /^za 4 jul · 00:30–08:30/);
  assert.equal(requests.data.requests[0]!.aangevraagd, "1 juli");
  const calls = await ask<{ entries: Row[] }>("contacts.timeline", { targetType: "chef", targetId: chef.id }, ctx);
  assert.equal(calls.data.entries[0]!.at, "ma 5 jan 2099, 00:15");
  const stars = await ask<{ recent: Row[] }>("chefs.feedback", { chefId: chef.id }, ctx);
  assert.equal(stars.data.recent[0]!.createdAt, "ma 5 jan 2099, 00:15");
  const log = await ask<{ entries: Row[] }>("audit.search", { resourceId: shift.id }, ctx);
  assert.equal(log.data.entries[0]!.when, "5 jan 2099, 00:15");
});

test("a moment the database gives as text is Dutch time as well", async () => {
  const { chef } = await makeJob({ shift: { startsAt: dutch("2026-07-03", "16:30"), endsAt: dutch("2026-07-04", "00:30") }, placement: { status: "completed" } });
  const { data } = await ask<{ lastWorkedAt: string }>("chefs.work_summary", { chefId: chef.id }, await actor());
  assert.equal(data.lastWorkedAt, "za 4 jul 2026, 00:30");
});

test("a client hears of the night shift that still goes on, and that there are more shifts than are named", async (t) => {
  const { client } = await makeJob({ shift: { startsAt: dutch("2027-07-03", "22:00"), endsAt: dutch("2027-07-04", "06:00") } });
  const ours = await actor({ kind: "client", entityId: client.id });
  const read = async () => (await ask<{ diensten: { wanneer: string }[]; meerDiensten?: string }>("onze.diensten", {}, ours)).data;
  at(t, "2027-07-04", "01:00");
  assert.deepEqual((await read()).diensten.map((s) => s.wanneer), ["za 3 jul, 22:00"]);
  for (let day = 5; day < 24; day++) {
    const date = `2027-07-${String(day).padStart(2, "0")}`;
    await makeShift({ clientId: client.id, startsAt: dutch(date, "10:00"), endsAt: dutch(date, "18:00") });
  }
  assert.deepEqual([(await read()).diensten.length, (await read()).meerDiensten], [20, undefined]);
  await makeShift({ clientId: client.id, startsAt: dutch("2027-07-24", "10:00"), endsAt: dutch("2027-07-24", "18:00") });
  assert.deepEqual([(await read()).diensten.length, (await read()).meerDiensten], [20, "Er zijn er meer dan 20. De rest staat onder Komende shifts."]);
  at(t, "2027-07-04", "06:30");
  assert.doesNotMatch(JSON.stringify((await read()).diensten), /za 3 jul/);
});

test("chef and client hear their own shifts in Dutch time, and today starts at Dutch midnight", async (t) => {
  const { client, chef, shift } = await makeJob({ shift: { startsAt: dutch("2027-07-04", "00:30") } });
  await makeJob({ shift: { startsAt: dutch("2027-07-03", "16:00"), endsAt: dutch("2027-07-03", "23:30"), clientId: client.id } });
  const mine = await actor({ kind: "chef", entityId: chef.id });
  const ours = await actor({ kind: "client", entityId: client.id });
  at(t, "2027-07-04", "01:00");

  const own = await ask<{ confirmed: { when: string }[] }>("mijn.diensten", {}, mine);
  assert.deepEqual(own.data.confirmed.map((c) => c.when), ["zo 4 jul, 00:30"]);
  const all = await ask<{ thisWeek: { shiftId: string; when: string }[]; diensten: { wanneer: string }[] }>("onze.diensten", {}, ours);
  assert.deepEqual(all.data.thisWeek.map((s) => [s.shiftId, s.when]), [[shift.id, "zo 4 jul, 00:30"]]);
  assert.deepEqual(all.data.diensten.map((s) => s.wanneer), ["zo 4 jul, 00:30"]);
});

test("availability begins with the Dutch day of today, also just after midnight", async (t) => {
  const chef = await makeChef();
  const day = (date: string, available: boolean) => ({ chefId: chef.id, date: new Date(`${date}T00:00:00Z`), available });
  await db.insert(chefAvailability).values([day("2027-07-03", true), day("2027-07-04", false), day("2027-07-05", true)]);
  const office = await actor();
  const own = await actor({ kind: "chef", entityId: chef.id });
  at(t, "2027-07-04", "00:30");

  type Office = { geblokkeerd: { datum: string }[]; expliciet_vrij: string[] };
  const { data } = await ask<Office>("chefs.availability", { chefId: chef.id }, office);
  assert.deepEqual([data.geblokkeerd.map((d) => d.datum), data.expliciet_vrij], [["zo 4 jul"], ["ma 5 jul"]]);
  const mine = await ask<{ futureEntries: number; nextAvailable: string }>("mijn.beschikbaarheid", {}, own);
  assert.deepEqual([mine.data.futureEntries, mine.data.nextAvailable], [2, "maandag 5 juli"]);
});

test("a chef with a shift just after midnight is taken on that Dutch day", async () => {
  const { chef } = await makeJob({ shift: { startsAt: dutch("2099-07-04", "00:30") } });
  await db.update(chefs).set({ vakniveau: "sous_chef" }).where(eq(chefs.id, chef.id));
  const ctx = await actor();
  const free = async (date: string) => {
    const { data } = await ask<{ matches: { chefId: string }[] }>("chefs.match_requirement", { roleNeeded: "sous_chef", date }, ctx);
    return data.matches.some((m) => m.chefId === chef.id);
  };
  assert.deepEqual([await free("2099-07-03"), await free("2099-07-04")], [true, false]);
});

test("a time without a zone is Dutch time, in summer and in winter; a written zone counts", async () => {
  const clientId = (await makeClient()).id;
  const ctx = await actor();
  const create = async (startsAt: string, endsAt: string) => {
    const input = { clientId, startsAt, endsAt, roleNeeded: "sous_chef" };
    const question = tools.get("shifts.create")!.describeAction!(input, ctx);
    const { data } = await ask<{ shiftId: string }>("shifts.create", input, ctx);
    const [row] = await db.select().from(shifts).where(eq(shifts.id, data.shiftId));
    return { question, start: row!.startsAt.toISOString() };
  };
  const summer = await create("2027-07-05T08:00", "2027-07-05T16:00");
  assert.equal(summer.start, "2027-07-05T06:00:00.000Z");
  assert.match(summer.question, /van ma 5 jul, 08:00 tot ma 5 jul, 16:00/);
  assert.equal((await create("2027-01-05T08:00:00", "2027-01-05T16:00:00")).start, "2027-01-05T07:00:00.000Z");
  assert.equal((await create("2027-07-05T08:00:00+02:00", "2027-07-05T14:00:00Z")).start, "2027-07-05T06:00:00.000Z");
});

test("a shift moves to the Dutch time that was asked", async () => {
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: dutch("2027-07-05", "08:00") });
  const ctx = await actor();
  await ask("shifts.update", { shiftId: shift.id, startsAt: "2027-07-05T09:00", endsAt: "2027-07-05T17:30" }, ctx);
  const [row] = await db.select().from(shifts);
  assert.deepEqual([row!.startsAt, row!.endsAt], [dutch("2027-07-05", "09:00"), dutch("2027-07-05", "17:30")]);
});

test("a date or time that does not exist is refused, and nothing is stored", async () => {
  const clientId = (await makeClient()).id;
  const ctx = await actor();
  for (const startsAt of ["2027-02-30T08:00", "2027-02-30T08:00:00+01:00", "2027-02-03T25:00", "morgen om 8 uur", ""]) {
    const input = { clientId, startsAt, endsAt: "2027-03-02T16:00", roleNeeded: "sous_chef" };
    assert.match(await refusal("shifts.create", input, ctx), /geen bestaande datum en tijd/, startsAt);
  }
  assert.match(await refusal("agenda.remember", { title: "Bellen", date: "2027-02-30" }, ctx), /geen bestaande datum en tijd/);
  assert.match(await refusal("agenda.remember", { title: "Bellen", date: "2027-02-03", time: "9 uur" }, ctx), /geen bestaande datum en tijd/);
  assert.equal((await db.select().from(shifts)).length, 0);
  assert.equal((await db.select().from(agendaEvents)).length, 0);
});

test("a time the clock skips is refused in words, unless a zone says which moment it is", async () => {
  const clientId = (await makeClient()).id;
  const shift = await makeShift({ clientId, startsAt: dutch("2027-03-28", "09:00") });
  const ctx = await actor();
  const input = { clientId, startsAt: "2027-03-28T02:30", endsAt: "2027-03-28T10:00", roleNeeded: "sous_chef" };
  const skipped = /02:30 bestaat niet op 28 maart/;

  assert.match(tools.get("shifts.create")!.describeAction!(input, ctx), /"2027-03-28T02:30" \(bestaat niet\)/);
  assert.match(await refusal("shifts.create", input, ctx), skipped);
  assert.match(await refusal("shifts.update", { shiftId: shift.id, startsAt: "2027-03-28T02:30:00" }, ctx), skipped);
  assert.match(await refusal("agenda.remember", { title: "Bellen", date: "2027-03-28", time: "02:30" }, ctx), skipped);
  assert.deepEqual((await db.select().from(shifts)).map((s) => s.startsAt), [dutch("2027-03-28", "09:00")]);
  assert.equal((await db.select().from(agendaEvents)).length, 0);

  const { data } = await ask<{ shiftId: string }>("shifts.create", { ...input, startsAt: "2027-03-28T02:30Z" }, ctx);
  const [row] = await db.select().from(shifts).where(eq(shifts.id, data.shiftId));
  assert.equal(row!.startsAt.toISOString(), "2027-03-28T02:30:00.000Z");
});

test("the card before the yes shows the time that is saved, and no card for a time that does not exist", async () => {
  const clientId = (await makeClient()).id;
  const shift = await makeShift({ clientId, startsAt: dutch("2027-06-12", "10:00") });
  const card = (name: string, input: object) => prepareAction(tools.get(name)!, input, "u");
  const times = async (name: string, input: object, label: string) => {
    const prepared = await card(name, input);
    assert.ok(prepared.ok, JSON.stringify(prepared));
    return prepared.card.lines.find((l) => l.label === label)?.value;
  };
  const create = { clientId, startsAt: "2027-06-12T08:00", endsAt: "2027-06-12T16:00", roleNeeded: "sous_chef" };
  const update = { shiftId: shift.id, startsAt: "2027-01-05T08:00", endsAt: "2027-01-05T16:00" };
  assert.match((await times("shifts.create", create, "Wanneer"))!, /12 juni.*08:00.*16:00/);
  assert.match((await times("shifts.update", update, "Tijd wordt"))!, /5 januari.*08:00.*16:00/);

  const refused = [
    await card("shifts.create", { ...create, startsAt: "2027-02-31T08:00" }),
    await card("shifts.update", { ...update, startsAt: "2027-02-31T08:00" }),
    await card("shifts.create", { ...create, startsAt: "2027-03-28T02:30" }),
  ].map((p) => (p.ok ? "a card" : p.error));
  assert.match(refused[0]!, /geen bestaande datum en tijd/);
  assert.match(refused[1]!, /geen bestaande datum en tijd/);
  assert.match(refused[2]!, /02:30 bestaat niet op 28 maart/);
});

test("a promise lands on the Dutch day and time, also when the clock changes that night", async (t) => {
  const ctx = await actor();
  const { summary } = await ask("agenda.remember", { title: "Contract mailen", date: "2027-03-28", time: "09:00" }, ctx);
  assert.match(summary, /op zo 28 mrt, 09:00/);
  at(t, "2027-07-04", "00:30");
  await ask("agenda.remember", { title: "Vandaag bellen" }, ctx);
  const rows = await db.select().from(agendaEvents).orderBy(agendaEvents.startsAt);
  assert.deepEqual(rows.map((r) => r.startsAt), [dutch("2027-03-28", "09:00"), dutch("2027-07-04", "09:00")]);
  assert.equal(formatDutchDay(rows[1]!.startsAt), "zo 4 jul");
});
