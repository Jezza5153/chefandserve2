/** "Mijn lijstje": the own reminders of somebody at the office, on the start page, on Planning and in the chat. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import DashboardPage from "@/app/(admin)/admin/business/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import { MyReminders } from "@/components/dashboard/MyReminders";
import { db } from "@/lib/db/client";
import { businessSettings, officeReminders } from "@/lib/db/schema";
import { addReminder, finishReminder, listReminders, postponeReminder, reopenReminder } from "@/lib/domain/office-reminders";
import { amsterdamDayKey, dutchInputValue, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeUser, signIn } from "../_support/factories";
import { cookieJar, login, revalidated } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";
import { actor, ask, run } from "./_tools";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
/** Wednesday 23 December 2026. */
const now = (t: TestContext, day = "2026-12-23", time = "12:00") => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
};
const bodies = async (userId: string) => (await listReminders(userId)).map((r) => r.body);
const add = (userId: string, body: string, day?: string, time?: string) =>
  addReminder({ userId, body, dueAt: day ? dutch(day, time ?? "12:00") : null, wholeDay: !time });
const when = async (id: string) => {
  const [r] = await db.select().from(officeReminders).where(eq(officeReminders.id, id));
  return [r!.dueAt && dutchInputValue(r!.dueAt), r!.wholeDay];
};
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
};
type Page = "/admin/business" | "/admin/planning";
/** Press a button of the list, as the page sends it. */
async function press(button: string, values: Record<string, string>, page: Page = "/admin/business"): Promise<unknown> {
  const { user } = login.session as { user: { id: string } };
  const action = actionOf(await MyReminders({ userId: user.id, page }), { button }) as unknown as
    (previous: null, data: FormData) => Promise<unknown>;
  return action(null, form({ page, ...values }));
}

test("two tasks at the same moment both stay, also of two people", async () => {
  const [anna, bob] = [await makeUser(), await makeUser()];
  await Promise.all([
    add(anna.id, "Offerte nakijken"),
    add(anna.id, "Contract mailen"),
    add(bob.id, "Jassen bestellen"),
  ]);
  assert.deepEqual((await bodies(anna.id)).sort(), ["Contract mailen", "Offerte nakijken"]);
  assert.deepEqual(await bodies(bob.id), ["Jassen bestellen"]);
});

test("somebody else cannot see, finish, move or bring back my task", async () => {
  const [anna, bob] = [await makeUser(), await makeUser()];
  const { id } = await add(anna.id, "Offerte nakijken", "2027-01-08", "14:00");
  const his = { userId: bob.id, id };
  assert.deepEqual([await finishReminder(his), await postponeReminder({ ...his, day: "2027-02-01" })], [false, false]);
  assert.deepEqual(await when(id), ["2027-01-08T14:00", false]);

  assert.equal(await finishReminder({ userId: anna.id, id }), true);
  assert.equal(await finishReminder({ userId: anna.id, id }), false, "done once");
  assert.equal(await reopenReminder(his), false);
  assert.deepEqual(await bodies(anna.id), []);
  assert.equal(await reopenReminder({ userId: anna.id, id }), true);
  assert.deepEqual(await bodies(anna.id), ["Offerte nakijken"]);
  assert.equal(await finishReminder({ userId: anna.id, id: "1" }), false, "an id that is none is no error");
});

test("a task on another day keeps its time on the clock, and its message goes out again", async (t) => {
  now(t);
  const { id: userId } = await makeUser();
  // The clock goes forward in the night before 28 March 2027.
  const timed = await add(userId, "Bellen", "2027-03-27", "14:00");
  const day = await add(userId, "Rooster maken", "2027-03-27");
  const none = await add(userId, "Ooit eens");
  await db.update(officeReminders).set({ remindedAt: new Date() });
  for (const { id } of [timed, day, none]) assert.equal(await postponeReminder({ userId, id, day: "2027-03-28" }), true);
  assert.deepEqual(await when(timed.id), ["2027-03-28T14:00", false]);
  assert.deepEqual(await when(day.id), ["2027-03-28T00:00", true]);
  assert.deepEqual(await when(none.id), ["2027-03-28T00:00", true]);
  assert.ok((await listReminders(userId)).every((r) => r.remindedAt === null));

  await finishReminder({ userId, id: timed.id });
  assert.equal(await postponeReminder({ userId, id: timed.id, day: "2027-04-01" }), false, "done stays done");
});

test("what stood in the old list is there after the move, in the same order", async () => {
  const user = await makeUser();
  const old = (n: number, body: string, dueAt: string | null, done = false) => ({
    id: `00000000-0000-4000-8000-00000000000${n}`, userId: user.id, body, dueAt, done, createdAt: `2026-12-0${n}T10:00:00.000Z`, completedAt: null,
  });
  await db.insert(businessSettings).values({
    key: "owner_reminders",
    value: { items: [old(1, "Zonder datum", null), old(2, "Om twee uur", "2027-01-04T14:00"), old(3, "Hele dag", "2027-01-04"), old(4, "Gedaan", null, true)] },
  });
  const migration = readFileSync("drizzle/0089_round6.sql", "utf8");
  const steps = migration.slice(migration.indexOf("-- THE MOVE")).split("--> statement-breakpoint");
  for (const step of steps) await db.execute(sql.raw(step));

  assert.deepEqual(await bodies(user.id), ["Hele dag", "Om twee uur", "Zonder datum"]);
  assert.deepEqual((await listReminders(user.id, { includeDone: true })).filter((r) => r.doneAt).map((r) => r.body), ["Gedaan"]);
  assert.deepEqual(await when(old(3, "", null).id), ["2027-01-04T00:00", true]);
});

test("the assistant promises a message only when one will come", async (t) => {
  now(t);
  t.after(() => ["ENABLED", "SEND"].forEach((name) => delete process.env[`OFFICE_REMINDERS_${name}`]));
  const ctx = await actor();
  const say = async (dueAt?: string) => (await ask("reminders.create", { body: "Contract mailen", dueAt }, ctx)).summary;
  const only = "Je ziet het op je beginpagina; een bericht krijg je nog niet.";

  assert.equal(await say("2026-12-25T14:00"), `Staat op je lijst voor vrijdag 14:00. ${only}`);
  assert.equal(await say("2026-12-24"), `Staat op je lijst voor morgen. ${only}`);
  assert.equal(await say("2027-01-08"), `Staat op je lijst voor vrijdag 8 januari 2027. ${only}`);
  assert.equal(await say(), "Staat op je lijst, zonder datum. Je ziet het op je beginpagina.");
  process.env.OFFICE_REMINDERS_ENABLED = "true";
  assert.match(await say("2026-12-25T14:00"), /een bericht krijg je nog niet/, "a trial sends nothing");
  process.env.OFFICE_REMINDERS_SEND = "true";
  assert.equal(await say("2026-12-25T14:00"), "Ik herinner je vrijdag om 14:00.");
  assert.equal(await say("2026-12-25"), "Ik herinner je vrijdag om 09:00.");
  assert.equal(await say("2026-12-23"), "Staat op je lijst voor vandaag. Je ziet het op je beginpagina.", "nine o'clock is over");
});

/* ----- on the screen --------------------------------------------------------- */

const search = { searchParams: Promise.resolve({}) };

test("the owner sees his own list on his start page and on Planning", async (t) => {
  now(t);
  const { id } = await signIn({ role: "owner" });
  await add(id, "Offerte nakijken", "2026-12-21");
  await add((await makeUser()).id, "Jassen bestellen", "2026-12-21");
  for (const page of [await show(await DashboardPage(search), "/admin/business"), await show(await PlanningPage(search), "/admin/planning")]) {
    assert.match(words(page), /Mijn lijstje .*Offerte nakijken te laat, was maandag 21 december/);
    assert.doesNotMatch(words(page), /Jassen bestellen/);
  }
});

test("a planner sees his own list on Planning and nobody else's", async (t) => {
  now(t);
  const { id } = await signIn({ role: "planner" });
  await add(id, "Jassen bestellen", "2026-12-23", "15:00");
  await add((await makeUser()).id, "Offerte nakijken", "2026-12-21");
  const text = words(await show(await PlanningPage(search), "/admin/planning"));
  assert.match(text, /Mijn lijstje .*Jassen bestellen vandaag om 15:00/);
  assert.doesNotMatch(text, /Offerte nakijken/);
});

test("Klaar, Morgen and Volgende week do what they say, and Zet terug brings a task back", async (t) => {
  now(t);
  const { id: userId } = await signIn({ role: "planner" });
  const [first, second] = [await add(userId, "Bellen", "2026-12-23", "15:00"), await add(userId, "Rooster maken", "2026-12-21")];
  const list = async () => words(await show(await MyReminders({ userId, page: "/admin/planning" })));
  const onPlanning = (button: string, id: string) => press(button, { id, ...STEP[button] }, "/admin/planning");
  const STEP: Record<string, { step: string }> = {
    Klaar: { step: "done" }, Morgen: { step: "tomorrow" }, "Volgende week": { step: "next-week" }, "Zet terug": { step: "reopen" },
  };

  assert.equal(await onPlanning("Morgen", first.id), null);
  assert.deepEqual(await when(first.id), ["2026-12-24T15:00", false]);
  assert.equal(await onPlanning("Volgende week", second.id), null);
  assert.deepEqual(await when(second.id), ["2026-12-30T00:00", true]);
  assert.match(await list(), /Vandaag hoeft er niets\. .*Later of zonder datum \(2\) .*Bellen morgen om 15:00 .*Rooster maken woensdag 30 december/);

  assert.equal(await onPlanning("Klaar", first.id), null);
  assert.match(await list(), /Vandaag afgevinkt \(1\) .*Bellen/);
  assert.match(String(await onPlanning("Morgen", first.id)), /Er is niets veranderd/);
  assert.equal(await onPlanning("Zet terug", first.id), null);
  assert.deepEqual(await bodies(userId), ["Bellen", "Rooster maken"]);
  assert.ok(revalidated.length > 0 && revalidated.every((path) => path === "/admin/planning"));
});

test("a task can be typed on the page itself, with a day and a time when there are any", async (t) => {
  now(t);
  const { id: userId } = await signIn({ role: "planner" });
  const type = (values: Record<string, string>) => press("Zet op mijn lijst", { body: "Bellen", day: "", time: "", ...values }, "/admin/planning");
  assert.match(String(await type({ body: " " })), /Schrijf in een paar woorden/);
  assert.match(String(await type({ day: "2026-12-22" })), /Die dag is al voorbij/);
  assert.match(String(await type({ time: "14:00" })), /Kies ook een dag/);
  assert.match(String(await type({ day: "2027-03-28", time: "02:30" })), /bestaat niet op 28 maart/);
  assert.match(String(await type({ day: "2027-02-30" })), /geen bestaande dag/);
  assert.deepEqual(await bodies(userId), []);

  assert.equal(await type({ body: "  Hele dag " , day: "2026-12-28" }), null);
  assert.equal(await type({ body: "Om twee uur", day: "2026-12-28", time: "14:00" }), null);
  assert.equal(await type({ body: "Ooit" }), null);
  assert.deepEqual(
    (await listReminders(userId)).map((r) => [r.body, r.dueAt && dutchInputValue(r.dueAt), r.wholeDay]),
    [["Hele dag", "2026-12-28T00:00", true], ["Om twee uur", "2026-12-28T14:00", false], ["Ooit", null, false]],
  );
});

test("whoever looks along as somebody else does not read the list and changes nothing on it", async (t) => {
  now(t);
  const admin = await makeUser({ status: "active" });
  const planner = await signIn({ role: "planner" });
  const { id } = await add(planner.id, "Jassen bestellen", amsterdamDayKey(new Date()));
  const finish = actionOf(await MyReminders({ userId: planner.id, page: "/admin/planning" }), { button: "Klaar" }) as unknown as
    (previous: null, data: FormData) => Promise<unknown>;

  cookieJar.set("cs_impersonate_target", planner.id);
  cookieJar.set("cs_impersonate_actor", admin.id);
  t.after(() => cookieJar.clear());
  login.session = { expires: "2099-01-01T00:00:00Z", user: { id: admin.id, email: admin.email, name: admin.name, kind: "internal", roles: ["super_admin"], hasPassword: true, totpEnabled: true } };
  const text = words(await show(await PlanningPage(search), "/admin/planning"));
  assert.match(text, /Mijn lijstje Dit lijstje is privé\. Je ziet het niet terwijl je meekijkt\./);
  assert.doesNotMatch(text, /Jassen bestellen/);
  assert.match(String(await finish(null, form({ page: "/admin/planning", id, step: "done" }))), /niet terwijl je met iemand meekijkt/);
  assert.deepEqual(await bodies(planner.id), ["Jassen bestellen"]);
});

test("a long list shows every task once: five of today, the rest one click away", async (t) => {
  now(t);
  const { id: userId } = await signIn({ role: "planner" });
  const names = ["A", "B", "C", "D", "E", "F", "G"].map((letter) => `Taak ${letter}.`);
  for (const [i, body] of names.entries()) await add(userId, body, `2026-12-${15 + i}`);
  await add(userId, "Taak later.", "2027-02-20");
  await add(userId, "Taak ooit.");
  const text = words(await show(await MyReminders({ userId, page: "/admin/planning" })));
  for (const body of [...names, "Taak later.", "Taak ooit."]) assert.equal(text.split(body).length, 2, body);
  const [open, rest] = text.split("Nog meer (4)");
  assert.deepEqual([open!.match(/Taak \w+\./g), rest!.match(/Taak \w+\./g)], [names.slice(0, 5), [...names.slice(5), "Taak later.", "Taak ooit."]]);
});

test("the buttons are for the office: somebody without that page changes nothing", async (t) => {
  now(t);
  const planner = await signIn({ role: "planner" });
  const { id } = await add(planner.id, "Bellen", "2026-12-23");
  // Not his start page.
  await assert.rejects(press("Klaar", { id, step: "done", page: "/admin/business" }));
  const chef = await signIn({ user: { kind: "chef" } });
  const own = await add(chef.id, "Van een chef", "2026-12-23");
  await assert.rejects(press("Klaar", { id: own.id, step: "done" }, "/admin/planning"));
  await assert.rejects(press("Zet op mijn lijst", { body: "Nog iets" }, "/admin/planning"));
  assert.deepEqual([await bodies(planner.id), await bodies(chef.id)], [["Bellen"], ["Van een chef"]]);
});

test("the assistant puts no empty line on the list", async () => {
  const ctx = await actor();
  const answer = await run("reminders.create", { body: "   " }, ctx);
  assert.notEqual(answer.status, "ok");
  assert.match(JSON.stringify(answer), /Waar moet ik je aan herinneren\?/);
  await ask("reminders.create", { body: " Offerte nakijken " }, ctx);
  assert.deepEqual(await bodies(ctx.actor.requestedByUserId), ["Offerte nakijken"]);
});
