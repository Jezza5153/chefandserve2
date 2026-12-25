/** The start of the day: for the people somebody chose, each with their own promises and what they may see. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { GET } from "@/app/api/cron/daily-briefing/route";
import { buildDailyBriefing } from "@/lib/ai/read-model/briefing";
import { invalidateSettingCache, setSettingValue } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import { agendaEvents, notifications, placementComments, users } from "@/lib/db/schema";
import { createAgendaEvent } from "@/lib/domain/agenda-events";
import { addReminder } from "@/lib/domain/office-reminders";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { createNotification } from "@/lib/integrations/notifications";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { giveRole, makeClient, makeHours, makeJob, makeShift, makeUser, readerWith, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { actor, ask } from "./_tools";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const TODAY = "2026-12-22";
/** Tuesday 22 December 2026, eight in the morning. */
const now = dutch(TODAY, "08:00");
const inTheMorning = (t: TestContext) => t.mock.timers.enable({ apis: ["Date"], now });

const own = (assignedTo: string, title: string, time = "10:00") =>
  createAgendaEvent({ type: "internal_reminder", title, startsAt: dutch(TODAY, time), assignedTo, createdBy: assignedTo });
const run = async (): Promise<Record<string, unknown>> => {
  const answer = await GET(cronRequest("daily-briefing"));
  return { status: answer.status, ...((await answer.json()) as Record<string, unknown>) };
};

test("everybody who was chosen gets their own morning, once, and nobody else does", async (t) => {
  inTheMorning(t);
  const owner = await signIn({ role: "owner", user: { name: "Eigenaar", email: "owner@test.invalid" } });
  const planner = await makeUser({ name: "Planner", email: "planner@test.invalid", status: "active" });
  await giveRole(planner.id, "planner");
  const third = await makeUser({ name: "Derde", status: "active" });
  await own(owner.id, "Bank bellen");
  await own(planner.id, "Rooster nakijken");
  const flowers = await own(owner.id, "Bloemen bestellen", "11:30");
  await db.update(agendaEvents).set({ assignedTo: null }).where(eq(agendaEvents.id, flowers.id));
  await addReminder({ userId: planner.id, body: "Sofie terugbellen", dueAt: dutch(TODAY, "09:00"), wholeDay: false });
  await setSettingValue("daily_briefing", { enabled: true, hour: 7, channels: {}, to: [owner.id, planner.id] }, owner.id);
  invalidateSettingCache();

  assert.equal((await run()).ok, true);
  assert.equal((await run()).skipped, "already_sent");

  const bells = await db.select().from(notifications);
  assert.deepEqual(bells.map((b) => b.userId).sort(), [owner.id, planner.id].sort());
  assert.ok(!bells.some((b) => b.userId === third.id));
  const [first, second] = [owner, planner].map(({ id }) => bells.find((b) => b.userId === id)!.body!);
  assert.match(first!, /10:00 Bank bellen/);
  assert.match(first!, /11:30 Bloemen bestellen/, "on nobody's name, so for everybody");
  assert.doesNotMatch(first!, /Rooster|Sofie/);
  assert.match(second!, /10:00 Rooster nakijken/);
  assert.match(second!, /Op je lijst: Sofie terugbellen/);
  assert.doesNotMatch(second!, /Bank bellen/);

  assert.deepEqual(mails.map((m) => m.to).flat().sort(), ["owner@test.invalid", "planner@test.invalid"]);
});

test("somebody who left does not get it; when nobody is left it is the first owner", async (t) => {
  inTheMorning(t);
  const owner = await signIn({ role: "owner" });
  const planner = await makeUser({ status: "active" });
  await setSettingValue("daily_briefing", { enabled: true, hour: 7, channels: { email: false }, to: [planner.id] }, owner.id);
  await db.update(users).set({ status: "disabled" }).where(eq(users.id, planner.id));
  invalidateSettingCache();
  assert.equal((await run()).ok, true);
  assert.deepEqual((await db.select().from(notifications)).map((n) => n.userId), [owner.id]);
});

test("a part somebody has no right to is not in it", async () => {
  const startsAt = dutch("2026-12-21", "10:00");
  for (const status of ["client_signed", "submitted"] as const) {
    const { chef, client, shift, placement } = await makeJob({ shift: { startsAt } });
    await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status, startedAt: startsAt });
  }
  await makeShift({ clientId: (await makeClient()).id, startsAt: dutch(TODAY, "17:00") });

  const all = await buildDailyBriefing(now, readerWith(...ROLE_GRANTS.owner!));
  assert.match(all.text, /1 urenregel nog niet rond/);
  assert.match(all.text, /1 urenregel wacht op goedkeuring/);
  assert.doesNotMatch(all.text, /€/);

  const planning = await buildDailyBriefing(now, readerWith("shifts.read", "planning.read"));
  assert.match(planning.text, /\*Vandaag\*\n• 1 dienst — ⚠ 1 nog niet ingevuld/);
  assert.doesNotMatch(planning.text, /uren|Je mensen/i);
  assert.deepEqual([planning.data.yesterday.unresolvedHours, planning.data.today.hoursAwaitingApproval], [0, 0]);
});

test("what a client wrote is counted, not quoted", async () => {
  const { client, placement } = await makeJob();
  const user = await makeUser({ kind: "client" });
  await db.insert(placementComments).values({
    placementId: placement.id, authorUserId: user.id, authorKind: "client", visibility: "client_visible",
    body: "Vorige keer was de saus aangebrand", createdAt: dutch("2026-12-21", "15:00"),
  });
  const { text } = await buildDailyBriefing(now, readerWith("shifts.read"));
  assert.ok(text.includes(`1 nieuwe opmerking van hotels (${client.companyName})`), text);
  assert.doesNotMatch(text, /saus/);
});

test("in the chat it has your new notifications, by title and only yours, and no private list for who looks along", async (t) => {
  inTheMorning(t);
  const ctx = await actor();
  const me = ctx.actor.requestedByUserId;
  const colleague = await makeUser({ status: "active" });
  await createNotification({ userId: me, type: "x", title: "Hotel wil een dienst wijzigen", body: "Lange uitleg" });
  await createNotification({ userId: colleague.id, type: "x", title: "Iets van een ander" });
  await addReminder({ userId: me, body: "Cadeau voor Sam", dueAt: dutch(TODAY, "09:00"), wholeDay: false });

  const mine = await ask<{ notifications: { unread: number; titles: string[] } }>("briefing.daily", {}, ctx);
  assert.deepEqual(mine.data.notifications, { unread: 1, titles: ["Hotel wil een dienst wijzigen"] });
  assert.match(mine.summary, /Nieuwe meldingen\*\n• Hotel wil een dienst wijzigen/);
  assert.match(mine.summary, /Cadeau voor Sam/);
  assert.doesNotMatch(mine.summary, /Lange uitleg|Iets van een ander/);

  cookieJar.set("cs_impersonate_target", colleague.id);
  cookieJar.set("cs_impersonate_actor", me);
  t.after(() => cookieJar.clear());
  assert.doesNotMatch((await ask("briefing.daily", {}, ctx)).summary, /Cadeau/);
});
