/** One bell at the moment somebody asked for, and only for that person. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import { GET } from "@/app/api/cron/office-reminders/route";
import { db } from "@/lib/db/client";
import { agendaEvents, notifications, officeReminders, users } from "@/lib/db/schema";
import { createAgendaEvent, reassignAgendaEvent } from "@/lib/domain/agenda-events";
import { addReminder, finishReminder, postponeReminder } from "@/lib/domain/office-reminders";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeUser, signIn } from "../_support/factories";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const at = (t: TestContext, day: string, time: string) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
};
const switches = (t: TestContext, ...names: string[]) => {
  for (const name of names) process.env[`OFFICE_REMINDERS_${name}`] = "true";
  t.after(() => names.forEach((name) => delete process.env[`OFFICE_REMINDERS_${name}`]));
};
const run = async (path = "x"): Promise<Record<string, unknown>> => {
  const answer = await GET(cronRequest(path));
  return { status: answer.status, ...((await answer.json()) as Record<string, unknown>) };
};
const bells = async () =>
  (await db.select().from(notifications).orderBy(notifications.createdAt)).map((n) => [n.userId, n.title, n.body, n.actionUrl]);
const add = (userId: string, body: string, day: string, time?: string) =>
  addReminder({ userId, body, dueAt: dutch(day, time ?? "12:00"), wholeDay: !time });

test("a reminder of 14:00 gives one bell at 14:05 and none at 14:10", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-20", "10:00");
  const planner = await signIn({ role: "planner" });
  await makeUser({ status: "active" });
  await add(planner.id, "Hotel bellen", "2026-12-23", "14:00");

  at(t, "2026-12-23", "13:55");
  assert.equal((await run()).sent, 0);
  at(t, "2026-12-23", "14:05");
  assert.equal((await run()).sent, 1);
  assert.deepEqual(await bells(), [
    [planner.id, "Herinnering: Hotel bellen", "Op je lijstje gezet op 20 december.", "/admin/planning"],
  ]);
  at(t, "2026-12-23", "14:10");
  assert.equal((await run()).sent, 0);
  assert.equal((await bells()).length, 1);
});

test("a whole day rings at nine in the morning, Dutch time, also after the clock changed", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2027-03-20", "10:00");
  const { id } = await signIn({ role: "owner" });
  await add(id, "Rooster maken", "2027-03-28");
  at(t, "2027-03-28", "08:55");
  assert.equal((await run()).sent, 0);
  at(t, "2027-03-28", "09:00");
  assert.equal((await run()).sent, 1);
  assert.equal((await bells())[0]![3], "/admin/business");
});

test("an item on the agenda rings at the name on it, and at nobody without a name", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-22", "10:00");
  const owner = await signIn({ role: "owner" });
  const other = await makeUser({ status: "active" });
  const item = { type: "intake_call" as const, startsAt: dutch("2026-12-23", "14:00"), createdBy: owner.id };
  await createAgendaEvent({ ...item, title: "Kennismaken", assignedTo: owner.id });
  await createAgendaEvent({ ...item, title: "Proefdraaien", assignedTo: other.id });
  const loose = await createAgendaEvent({ ...item, title: "Iemand?" });
  await db.update(agendaEvents).set({ assignedTo: null }).where(eq(agendaEvents.id, loose.id));
  const done = await createAgendaEvent({ ...item, title: "Al geweest" });
  await db.update(agendaEvents).set({ status: "done" }).where(eq(agendaEvents.id, done.id));

  at(t, "2026-12-23", "14:05");
  assert.equal((await run()).sent, 2);
  await run();
  const about = "Intakegesprek op de agenda, vandaag om 14:00.";
  assert.deepEqual((await bells()).sort((a, b) => String(a[1]).localeCompare(String(b[1]))), [
    [owner.id, "Herinnering: Kennismaken", about, "/admin/business/agenda"],
    [other.id, "Herinnering: Proefdraaien", about, null],
  ]);
});

test("an item that goes to somebody else rings for that person too, and not again for whoever keeps it", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-22", "10:00");
  const owner = await signIn({ role: "owner" });
  const other = await makeUser({ status: "active" });
  const { id } = await createAgendaEvent({
    type: "intake_call",
    title: "Kennismaken",
    startsAt: dutch("2026-12-23", "14:00"),
    createdBy: owner.id,
    assignedTo: owner.id,
  });
  at(t, "2026-12-23", "14:05");
  await run();
  await reassignAgendaEvent({ id, assignedTo: owner.id, actorUserId: owner.id });
  await run();
  assert.deepEqual((await bells()).map(([to]) => to), [owner.id]);

  await reassignAgendaEvent({ id, assignedTo: other.id, actorUserId: owner.id });
  await run();
  await run();
  assert.deepEqual((await bells()).map(([to, title]) => [to, title]), [
    [owner.id, "Herinnering: Kennismaken"],
    [other.id, "Herinnering: Kennismaken"],
  ]);
});

test("done, moved, long ago, typed too late and of somebody who left: no bell", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-20", "10:00");
  const { id: userId } = await signIn({ role: "owner" });
  const gone = await makeUser({ status: "active" });
  await add(userId, "Te lang geleden", "2026-12-21", "14:00");
  const [finished, moved] = [await add(userId, "Klaar", "2026-12-23", "14:00"), await add(userId, "Later", "2026-12-23", "14:00")];
  await add(gone.id, "Van wie weg is", "2026-12-23", "14:00");
  await db.update(users).set({ status: "disabled" }).where(eq(users.id, gone.id));
  await finishReminder({ userId, id: finished.id });

  at(t, "2026-12-23", "14:02");
  await postponeReminder({ userId, id: moved.id, day: "2026-12-24" });
  await add(userId, "Net te laat getypt", "2026-12-23", "14:00");
  const answer = await run();
  assert.deepEqual([answer.sent, answer.tooOld], [0, 1]);
  assert.deepEqual(await bells(), []);
  at(t, "2026-12-24", "14:00");
  await run();
  assert.deepEqual((await bells()).map((b) => b[1]), ["Herinnering: Later"]);
});

test("off it does nothing, and a trial says for whom and when, not what it is about", async (t) => {
  at(t, "2026-12-20", "10:00");
  const { id, name } = await signIn({ role: "owner", user: { name: "Kantoor Een" } });
  await add(id, "Iets persoonlijks", "2026-12-23", "14:00");
  at(t, "2026-12-23", "14:05");
  assert.deepEqual(await run(), { status: 200, ok: true, skipped: "disabled" });
  switches(t, "ENABLED");
  const trial = await run();
  assert.equal(trial.wouldSend, 1);
  assert.deepEqual(trial.who, [{ voor: name, soort: "eigen lijstje", moment: "wo 23 dec, 14:00" }]);
  assert.doesNotMatch(JSON.stringify(trial), /persoonlijks/);
  assert.deepEqual(await bells(), []);
  assert.equal((await GET(new Request("https://app.test.invalid/x"))).status, 401);
});

test("a bell that could not be written is tried again with the next run", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-23", "13:00");
  const { id } = await signIn({ role: "owner" });
  await add(id, "Hotel bellen", "2026-12-23", "14:00");
  at(t, "2026-12-23", "14:05");
  await db.execute(sql`alter table notifications rename to notifications_away`);
  try {
    assert.equal((await run()).status, 502);
  } finally {
    await db.execute(sql`alter table notifications_away rename to notifications`);
  }
  const [row] = await db.select().from(officeReminders);
  assert.equal(row!.remindedAt, null);
  assert.equal((await run()).sent, 1);
});

test("two runs at the same moment ring one bell", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-23", "13:00");
  const { id } = await signIn({ role: "owner" });
  await add(id, "Hotel bellen", "2026-12-23", "14:00");
  at(t, "2026-12-23", "14:05");
  await Promise.all([run(), run()]);
  assert.equal((await bells()).length, 1);
});

test("a long task stands in full in the message, and short in its title", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-23", "13:00");
  const { id } = await signIn({ role: "owner" });
  const text = `${"heel ".repeat(30)}lang`;
  await add(id, text, "2026-12-23", "14:00");
  at(t, "2026-12-23", "14:05");
  await run();
  const [[, title, body]] = (await bells()) as [string[]];
  assert.ok(title!.length <= 95 && title!.endsWith("…"));
  assert.ok(body!.startsWith(text));
});

test("an item on the agenda is tried again too, and only the office has a bell for it", async (t) => {
  switches(t, "ENABLED", "SEND");
  at(t, "2026-12-23", "13:00");
  const owner = await signIn({ role: "owner" });
  const chef = await makeUser({ kind: "chef", status: "active" });
  const item = { type: "intake_call" as const, startsAt: dutch("2026-12-23", "14:00"), createdBy: owner.id };
  await createAgendaEvent({ ...item, title: "Kennismaken" });
  await createAgendaEvent({ ...item, title: "Op een verkeerde naam", assignedTo: chef.id });
  await add(chef.id, "Van een chef", "2026-12-23", "14:00");
  at(t, "2026-12-23", "14:05");
  await db.execute(sql`alter table notifications rename to notifications_away`);
  try {
    assert.equal((await run()).status, 502);
  } finally {
    await db.execute(sql`alter table notifications_away rename to notifications`);
  }
  assert.equal((await run()).sent, 1);
  assert.deepEqual((await bells()).map(([to, title]) => [to, title]), [[owner.id, "Herinnering: Kennismaken"]]);
});
