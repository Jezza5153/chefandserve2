/** What a client sees, signs and gets by mail about hours: the client price, never the chef's pay. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import ChefHoursFormPage from "@/app/(chef)/chef/hours/[placementId]/page";
import ClientDashboardPage from "@/app/(client)/client/page";
import ClientHoursPage from "@/app/(client)/client/shifts/[shiftId]/hours/page";
import { sendHoursReminder } from "@/lib/ai/actions/send-hours-reminder";
import { CLIENT_TOOLS } from "@/lib/ai/tools/portal-index";
import type { ToolContext } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import { clientContacts, emailMessages, notificationPrefs, notifications, shiftHourSurcharges } from "@/lib/db/schema";
import { correctApprovedHours, currentHours, type HoursChange } from "@/lib/domain/hours-corrections";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { actionOn, form, makeWorkedJob, read, textOf } from "./_hours";

useDatabase();

// 224 euro for eight hours at 28 euro.
const CHEF_PAY = /224,00|28,00/;

const signPage = (shiftId: string) =>
  ClientHoursPage({ params: Promise.resolve({ shiftId }), searchParams: Promise.resolve({}) });

/** The chef fills in 10:00 to 18:00 on the form and presses send. */
async function chefSubmits(placementId: string) {
  const page = await ChefHoursFormPage({
    params: Promise.resolve({ placementId }),
    searchParams: Promise.resolve({}),
  });
  const fields = { placementId, startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00", breakMinutes: "0" };
  assert.equal(await redirectOf(actionOn(page, "submitHours")(form(fields))), "/chef/hours?ok=submitted");
}

test("the sign page shows the client price without VAT and nothing about the chef's pay", async () => {
  const job = await makeWorkedJob({ status: "submitted" });
  await job.asClient();
  const page = read(await signPage(job.shift.id));
  assert.match(page, /Bedrag excl\. btw € 360,00/);
  assert.doesNotMatch(page, CHEF_PAY);
});

test("a client reads the surcharge he pays, not the one the chef gets", async () => {
  const yesterday = new Date(Date.now() - 24 * 3600_000);
  const job = await makeWorkedJob({ status: "admin_approved", adminApprovedAt: yesterday, startedAt: yesterday });
  await db.insert(shiftHourSurcharges).values({
    shiftHoursId: job.hours.id, ruleCode: "night", label: "Nachttoeslag", minutes: 113,
    clientPctBps: 5000, chefPctBps: 5000, baseClientRateCents: 4500, baseChefRateCents: 2800,
    clientAmountCents: 4238, chefAmountCents: 2637,
  });
  await job.asClient();
  const page = read(await signPage(job.shift.id));
  assert.match(page, /Bedrag excl\. btw € 402,38/);
  assert.match(page, /Waarvan toeslag € 42,38/);
  assert.doesNotMatch(page, /26,37|250,37/);
  assert.doesNotMatch(page, CHEF_PAY);
  assert.match(read(await ClientDashboardPage()), /€ ?402(,38)?/);
});

test("the sign page says so when the client rate is still missing", async () => {
  const job = await makeWorkedJob({ status: "submitted", clientRateCents: 0 });
  await job.asClient();
  const page = read(await signPage(job.shift.id));
  assert.match(page, /Bedrag excl\. btw Nog niet bekend/);
  assert.doesNotMatch(page, /€/);
});

test("signing mails the chef his own pay and the day of the shift", async () => {
  const job = await makeWorkedJob({ status: "submitted" });
  await job.asClient();
  const page = await signPage(job.shift.id);
  await redirectOf(actionOn(page, "sign")(form({ hoursId: job.hours.id, shiftId: job.shift.id })));

  assert.equal(mails.filter((m) => m.to.includes(job.client.email!)).length, 0);
  const [toChef, toOffice] = mails.map((m) => textOf(m.html));
  assert.match(toChef!, /maandag 12 oktober.*€224,00/);
  assert.match(toOffice!, /maandag 12 oktober.*€224,00.*€360,00/);
});

test("sending hours back tells the chef which day it is about", async () => {
  const job = await makeWorkedJob({ status: "submitted" });
  await job.asClient();
  const page = await signPage(job.shift.id);
  const fields = { hoursId: job.hours.id, shiftId: job.shift.id, clientNotes: "Pauze klopt niet" };
  await redirectOf(actionOn(page, "reject")(form(fields)));
  assert.match(textOf(mails[0]!.html), /maandag 12 oktober/);
});

test("the mail after a chef sends in hours has the client price and the right day", async () => {
  const job = await makeWorkedJob({ status: "draft" });
  const clientUser = await job.asClient();
  await job.asChef();
  await chefSubmits(job.placement.id);

  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0]!.to, [job.client.email]);
  assert.match(mails[0]!.subject, /maandag 12 oktober/);
  const mail = textOf(mails[0]!.html);
  assert.match(mail, /maandag 12 oktober/);
  assert.match(mail, /Bedrag excl\. btw €360,00/);
  assert.doesNotMatch(mail, CHEF_PAY);

  // The page behind the link shows the same times.
  assert.match(mail, /Ingediend 10:00 tot 18:00/);
  await job.asClient();
  assert.match(read(await signPage(job.shift.id)), /Ingevuld 10:00 – 18:00/);

  const bell = await db.select().from(notifications).where(eq(notifications.userId, clientUser.id));
  assert.deepEqual(
    bell.map((b) => [b.type, b.actionUrl]),
    [["hours_to_sign", `/client/shifts/${job.shift.id}/hours`]],
  );
  assert.deepEqual((await db.select().from(emailMessages)).map((m) => m.toEmail), [job.client.email]);
});

test("the mail goes to the client's contact for hours when there is one", async () => {
  const job = await makeWorkedJob({ status: "draft" });
  await db.insert(clientContacts).values({
    clientId: job.client.id,
    name: "Contact",
    email: "hours@test.invalid",
    role: "hours_approval",
  });
  await job.asChef();
  await chefSubmits(job.placement.id);
  assert.deepEqual(mails.map((m) => m.to), [["hours@test.invalid"]]);
});

test("a client who switched this mail off still gets the message in the portal", async () => {
  const job = await makeWorkedJob({ status: "draft" });
  const user = await job.asClient();
  await db.insert(notificationPrefs).values({ userId: user.id, prefs: { hours_ready_to_sign: false } });
  await job.asChef();
  await chefSubmits(job.placement.id);
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(notifications).where(eq(notifications.userId, user.id))).length, 1);
});

test("the mail says so when the client rate is still missing", async () => {
  const job = await makeWorkedJob({ status: "draft", clientRateCents: 0 });
  await job.asChef();
  await chefSubmits(job.placement.id);
  const mail = textOf(mails[0]!.html);
  assert.match(mail, /Bedrag excl\. btw Nog niet bekend/);
  assert.doesNotMatch(mail, /€/);
});

test("the reminder to sign holds no amount", async () => {
  const job = await makeWorkedJob({ status: "submitted" });
  assert.equal((await sendHoursReminder(job.hours.id)).ok, true);
  const mail = textOf(mails[0]!.html);
  assert.match(mail, /maandag 12 oktober/);
  assert.doesNotMatch(mail, /€/);
});

test("the client's assistant cannot read what a chef earns", async () => {
  // 28,77 an hour is 230,16 for the shift: as a whole number, not as a piece of an id.
  const pay = /(?<![\w-])(28[.,]?77|230([.,]16)?|23016)(?!\w)|rate|tarief|loon|marge/i;
  const rates = { chefRateCents: 2877, clientRateCents: 4500 };
  for (const status of ["submitted", "admin_approved"] as const) {
    const job = await makeWorkedJob({ status, adminApprovedAt: new Date(), ...rates });
    const ctx = { actor: { subject: { kind: "client", entityId: job.client.id } } } as unknown as ToolContext;
    for (const tool of CLIENT_TOOLS) {
      const answer = JSON.stringify(await tool.run({ shiftId: job.shift.id }, ctx));
      assert.doesNotMatch(answer, pay, tool.name);
    }
  }
});

/** The office corrects approved hours. */
async function correct(hoursId: string, change: Partial<HoursChange>, actorUserId: string) {
  const { startedAt, endedAt, breakMinutes, chefRateCents, clientRateCents, lastCorrectionId } = (await currentHours(hoursId))!;
  const done = await correctApprovedHours({
    hoursId, startedAt, endedAt, breakMinutes, chefRateCents, clientRateCents, ...change,
    reason: "Afspraak met de keuken", basedOn: lastCorrectionId, actorUserId,
  });
  assert.ok(done.ok);
}

test("corrected hours are on the pages of client and chef once they hear of it, each with the own amount", async (t) => {
  const flags = env as Record<string, unknown>;
  t.after(() => void (flags.HOURS_CORRECTION_NOTICE_ENABLED = undefined));
  const job = await makeWorkedJob();
  await correct(job.hours.id, { endedAt: new Date("2026-10-12T15:30:00Z") }, (await signIn({ role: "owner" })).id);
  const clientPage = async () => {
    await job.asClient();
    return read(await signPage(job.shift.id));
  };
  const chefPage = async () => {
    await job.asChef();
    return read(await ChefHoursFormPage({ params: Promise.resolve({ placementId: job.placement.id }), searchParams: Promise.resolve({}) }));
  };
  for (const page of [await clientPage(), await chefPage()]) {
    assert.match(page, /10:00.{1,5}18:00/);
    assert.doesNotMatch(page, /gecorrigeerd|17:30/);
  }

  flags.HOURS_CORRECTION_NOTICE_ENABLED = "true";
  const client = await clientPage();
  assert.match(client, /Deze uren zijn gecorrigeerd nadat ze waren goedgekeurd\. Klopt er iets niet\? Bel .*Gewerkt 10:00 – 17:30 .*Bedrag excl\. btw € 337,50/);
  assert.doesNotMatch(client, /360,00|210,00|224,00|keuken/);
  const chef = await chefPage();
  assert.match(chef, /Klopt het niet\? Bel \+?\d/);
  assert.match(chef, /17:30/);
  assert.match(chef, /€ 210,00/);
  assert.doesNotMatch(chef, /224,00|337,50|360,00|keuken/);
});

test("a correction of only the price of the client stays off the page of the chef", async (t) => {
  const flags = env as Record<string, unknown>;
  t.after(() => void (flags.HOURS_CORRECTION_NOTICE_ENABLED = undefined));
  flags.HOURS_CORRECTION_NOTICE_ENABLED = "true";
  const job = await makeWorkedJob();
  await correct(job.hours.id, { clientRateCents: 5_000 }, (await signIn({ role: "owner" })).id);
  await job.asChef();
  const chef = read(await ChefHoursFormPage({ params: Promise.resolve({ placementId: job.placement.id }), searchParams: Promise.resolve({}) }));
  assert.match(chef, /€ 224,00/);
  assert.doesNotMatch(chef, /gecorrigeerd/);
  await job.asClient();
  assert.match(read(await signPage(job.shift.id)), /gecorrigeerd.*€ 400,00/);
});
