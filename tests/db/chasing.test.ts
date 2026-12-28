/** Who is due for a reminder: not too early, not twice, and not next to the job that does it by itself. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { sendHoursReminder } from "@/lib/ai/actions/send-hours-reminder";
import { prepareAction } from "@/lib/ai/runtime/action-card";
import { setFlag, SETTING_KEYS } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, chefs, emailMessages, placements, profileDataRequests, shiftHours } from "@/lib/db/schema";
import { hoursToChase } from "@/lib/domain/chasing";
import { preparedWork } from "@/lib/domain/prepared-work";
import { addDaysToKey, parseDutchDateTime } from "@/lib/dutch-time";
import { CATALOG } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makeShift, makeUser } from "../_support/factories";
import { mails } from "../_support/preload";
import { tools } from "./_tools";

useDatabase();

/** So many days from Tuesday 12 January, at this Dutch time. */
const day = (n: number, time = "12:00") => parseDutchDateTime(addDaysToKey("2027-01-12", n), time)!;
const today = (t: TestContext, at = day(0)) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: at });
};

async function hours(who: { clientId?: string; chefId?: string }, v: Partial<typeof shiftHours.$inferInsert>) {
  const clientId = who.clientId ?? (await makeClient()).id;
  const chefId = who.chefId ?? (await makeChef()).id;
  const shift = await makeShift({ clientId, status: "completed", startsAt: day(-12), endsAt: day(-12, "20:00") });
  const [placement] = await db.insert(placements).values({ shiftId: shift.id, chefId, status: "completed" }).returning();
  return makeHours({ placementId: placement!.id, shiftId: shift.id, chefId, clientId, startedAt: day(-12), ...v });
}
/** Waits for the client since so many days ago, or for the chef. */
const unsigned = (days: number, clientId?: string) => hours({ clientId }, { status: "submitted", submittedAt: day(-days, "11:00"), createdAt: day(-12) });
const notSent = (days: number, chefId?: string) => hours({ chefId }, { status: "draft", createdAt: day(-days, "11:00") });

const mailed = (hoursId: string, to: "Chef" | "Klant", at: Date, status: "sent" | "bounced" = "sent") =>
  db.insert(emailMessages).values({
    ...{ toEmail: "iemand@test.invalid", template: `HoursReminder${to}Email`, eventKey: "hours_reminder", entityType: "shift_hours", entityId: hoursId },
    ...{ status, createdAt: at },
  });
const byJob = (hoursId: string, action: string, stage: string, at: Date) =>
  db.insert(auditLog).values({ action, resource: "shift_hours", resourceId: hoursId, after: { stage }, createdAt: at });
const due = async () => (await hoursToChase(new Date())).map((h) => h.hoursId);

test("a chef is due after one day and a client after five, the times of the job", async (t) => {
  today(t);
  const [client, chef] = [await unsigned(5), await notSent(1)];
  await unsigned(4);
  await notSent(0);
  assert.deepEqual(await due(), [client.id, chef.id]);
});

test("reminded less than three days ago is not due again, about whatever hours it was; a mail that bounced does not count", async (t) => {
  today(t);
  const { id: clientId } = await makeClient();
  const [old, other] = [await unsigned(8, clientId), await unsigned(6, clientId)];
  await mailed(other.id, "Klant", day(-1));
  assert.deepEqual(await due(), []);
  today(t, day(2, "11:59"));
  assert.deepEqual(await due(), []);
  today(t, day(2, "12:01"));
  assert.deepEqual(await due(), [old.id, other.id]);

  await db.delete(emailMessages);
  await mailed(other.id, "Klant", day(2), "bounced");
  // To the chef of these hours, and to the office: the client heard nothing.
  await mailed(old.id, "Chef", day(2));
  await byJob(old.id, "shift_hours.reminder_klant", "admin_10d", day(2));
  assert.deepEqual(await due(), [old.id, other.id]);
  await byJob(old.id, "shift_hours.reminder_klant", "klant_5d", day(2));
  assert.deepEqual(await due(), [], "the job reminded this client before somebody switched it off");
});

test("while the job sends the reminders nobody has to", async (t) => {
  today(t);
  await unsigned(8);
  await notSent(8);
  const { id } = await makeUser();
  await setFlag(SETTING_KEYS.hoursReminders, true, id);
  assert.deepEqual(await due(), []);
  await setFlag(SETTING_KEYS.hoursReminders, false, id);
  assert.equal((await due()).length, 2);
});

test("the card says when the last reminder was, and the same hours do not get a second one on one day", async (t) => {
  today(t);
  const row = await unsigned(8);
  const card = async () => {
    const made = await prepareAction(tools.get("hours.send_reminder")!, { hoursId: row.id }, "somebody");
    return made.ok ? made.card.lines.find(({ label }) => label === "Laatste herinnering")!.value : made.error;
  };
  assert.equal(await card(), "Nog niet eerder herinnerd");
  await mailed(row.id, "Klant", day(-4));
  assert.equal(await card(), "vrijdag 8 januari");
  await mailed(row.id, "Klant", day(0, "09:05"));
  assert.equal(await card(), "Hierover is vandaag om 09:05 al een herinnering gestuurd.");

  // Somebody else was first, after this card was made.
  assert.deepEqual(await sendHoursReminder(row.id), { ok: false, reason: "Hierover is vandaag om 09:05 al een herinnering gestuurd." });
  assert.equal(mails.length, 0);
  today(t, day(1));
  assert.equal((await sendHoursReminder(row.id)).ok, true);
  assert.equal(mails.length, 1);
});

test("a mail to every chef who misses something skips whoever was asked in the past week; asking one chef still works", async (t) => {
  today(t);
  const chef = async (fullName: string) => makeChef({ fullName, userId: (await makeUser({ status: "active", kind: "chef" })).id });
  const [jo, sam] = [await chef("Jo Kok"), await chef("Sam Pan")];
  await db.insert(profileDataRequests).values({ chefId: jo.id, status: "sent", createdAt: day(-3) });
  const tool = tools.get("onboarding.request_missing")!;
  const card = async (input: { chefId?: string }) => {
    const made = await prepareAction(tool, input, "somebody");
    assert.ok(made.ok, made.ok ? "" : made.error);
    return made.card;
  };
  const all = await card({});
  assert.deepEqual(all.lines.map(({ label }) => label), ["Sam Pan"]);
  assert.match(all.warning!, /De afgelopen week al gevraagd, nu niet opnieuw: Jo Kok\./);
  assert.deepEqual((await card({ chefId: jo.id })).lines.at(-1), { label: "Laatst gevraagd", value: "zaterdag 9 januari" });

  const { id } = await makeUser();
  const ctx = { actor: { effectivePerms: new Set<string>(CATALOG.map((p) => p.key)), requestedByUserId: id }, channel: "dashboard" } as never;
  const { summary } = (await tool.run({}, ctx)) as { summary: string };
  assert.match(summary, /^1 chef\(s\) een verzoek gestuurd.* 1 chef\(s\) overgeslagen: die zijn de afgelopen week al gevraagd\./);
  assert.deepEqual(mails.map((m) => m.to), [[sam.email]]);
  const again = await prepareAction(tool, {}, "somebody");
  assert.equal(again.ok, false);
});

test("for an ID that ran out the chef can be asked for a new one, not again within a week", async (t) => {
  today(t);
  const user = await makeUser({ status: "active", kind: "chef" });
  const { chef } = await makeJob({ shift: { startsAt: day(3), endsAt: day(3, "20:00") }, placement: { status: "confirmed" } });
  await db.update(chefs).set({ userId: user.id, idExpiresAt: addDaysToKey("2027-01-12", -1) });
  const [paper] = await db
    .insert(chefDocuments)
    .values({ chefId: chef.id, type: "id_document", r2Key: "x", filename: "x.pdf", mimeType: "application/pdf", sizeBytes: 1, status: "verified", expiresAt: day(-1) })
    .returning();
  const line = async () => (await preparedWork({ userId: "u", rights: new Set(CATALOG.map((p) => p.key)), now: new Date() })).find((l) => l.key === `paper:${chef.id}`)!;
  assert.equal((await line()).does, "Vraag om nieuw ID-bewijs klaarzetten");

  await db.insert(profileDataRequests).values({ chefId: chef.id, status: "sent", createdAt: day(-2) });
  const asked = await line();
  assert.equal(asked.does, undefined);
  assert.match(asked.why, /De chef is op 10 januari om nieuwe gegevens gevraagd\.$/);
  await db.update(profileDataRequests).set({ createdAt: day(-7) });
  assert.ok((await line()).does);
  await db.update(chefDocuments).set({ type: "certificate" });
  assert.equal((await line()).does, undefined, `there is no place on their page for a new ${paper!.type}`);
});
