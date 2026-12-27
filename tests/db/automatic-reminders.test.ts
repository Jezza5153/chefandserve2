/** Automatic reminders: looking first, sending only on purpose, never a flood and never too late. */
import { cronRequest } from "./_ops-settings";
import "./_invoice-store";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import { GET as invoiceRoute } from "@/app/api/cron/invoice-reminders/route";
import { GET as offerRoute } from "@/app/api/cron/offer-expiry/route";
import { GET as shiftRoute } from "@/app/api/cron/shift-reminders/route";
import { sellerFrom } from "@/lib/company-details";
import { db } from "@/lib/db/client";
import { chefs, clients, invoices, notifications, placements } from "@/lib/db/schema";
import { registerPayment } from "@/lib/domain/invoice-payments";
import { amsterdamCalendarDayUTC } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeClient, makeJob, makeUser, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { COMPANY } from "./_company";

useDatabase();

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const answerOf = async (route: (req: Request) => Promise<Response>, query = "") => (await route(cronRequest(`x${query}`))).json();

type Job = "INVOICE_REMINDERS" | "OFFER_EXPIRY_SWEEP" | "SHIFT_REMINDERS";
function settings(t: TestContext, job: Job, ...on: ("ENABLED" | "SEND")[]) {
  for (const name of ["ENABLED", "SEND"] as const) delete process.env[`${job}_${name}`];
  for (const name of on) process.env[`${job}_${name}`] = "true";
  t.after(() => {
    for (const name of ["ENABLED", "SEND"]) delete process.env[`${job}_${name}`];
  });
}

let number = 0;
async function overdueInvoice(days: number, v: Partial<typeof invoices.$inferInsert> = {}, email: string | null = "hotel@test.invalid") {
  const client = await makeClient({ email });
  const dueDate = amsterdamCalendarDayUTC(new Date(Date.now() - days * DAY));
  const [row] = await db
    .insert(invoices)
    .values({
      clientId: client.id,
      number: `2026-${String(++number).padStart(4, "0")}`,
      status: "sent",
      billToName: client.companyName,
      periodStart: dueDate,
      periodEnd: dueDate,
      issueDate: dueDate,
      dueDate,
      totalCents: 12_100,
      ...v,
    })
    .returning();
  return { client, invoice: row! };
}
const invoiceNow = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;

test("a job that is off does nothing, but you can look what it would do", async (t) => {
  settings(t, "INVOICE_REMINDERS");
  const { client, invoice } = await overdueInvoice(5);
  assert.deepEqual((await answerOf(invoiceRoute)).skipped, "disabled");

  const trial = await answerOf(invoiceRoute, "?dryRun=1");
  assert.equal(trial.wouldSend, 1);
  assert.deepEqual(
    trial.who.map((w: Record<string, unknown>) => [w.factuur, w.klant, w.aan, w.dagenTeLaat]),
    [[invoice.number, client.companyName, ["hotel@test.invalid"], 5]],
  );
  assert.equal(mails.length, 0);
});

test("switching a job on is a trial, sending needs a second setting", async (t) => {
  settings(t, "INVOICE_REMINDERS", "ENABLED");
  const { invoice } = await overdueInvoice(5);
  const trial = await answerOf(invoiceRoute);
  assert.equal(trial.ok, true);
  assert.match(trial.skipped, /^Proef: er zouden er nu 1 uitgaan, er is niets verstuurd\. Zet INVOICE_REMINDERS_SEND op true/);
  assert.equal(mails.length, 0);
  assert.equal((await invoiceNow(invoice.id)).reminderCount, 0);

  settings(t, "INVOICE_REMINDERS", "ENABLED", "SEND");
  const real = await answerOf(invoiceRoute);
  assert.deepEqual([real.skipped, real.sent, real.failed], [undefined, 1, 0]);
  assert.deepEqual(mails.map((m) => m.to), [["hotel@test.invalid"]]);
  assert.equal((await answerOf(invoiceRoute)).found, 0, "the same invoice is not chased again the next day");
  assert.equal(mails.length, 1);
});

test("the first run leaves old invoices alone and sends a small number", async (t) => {
  settings(t, "INVOICE_REMINDERS", "ENABLED", "SEND");
  for (let i = 0; i < 12; i++) await overdueInvoice(5 + i);
  const { invoice: old } = await overdueInvoice(200);
  const { invoice: chased } = await overdueInvoice(30, { reminderCount: 3 });

  const first = await answerOf(invoiceRoute);
  assert.deepEqual([first.found, first.tooOld, first.sent, first.overLimit], [13, 1, 10, 2]);
  assert.deepEqual(first.handmatigOppakken, [chased.number]);
  assert.equal(mails.length, 10);
  assert.equal((await invoiceNow(old.id)).lastReminderAt, null);
  assert.equal((await answerOf(invoiceRoute)).sent, 2, "the rest follows with the next run");
});

test("a reminder that no mailbox took is counted as failed, not as a reminder", async (t) => {
  settings(t, "INVOICE_REMINDERS", "ENABLED", "SEND");
  const user = await makeUser({ kind: "client" });
  const { client, invoice } = await overdueInvoice(5);
  await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
  mailService.refuse = "quota";
  t.after(() => (mailService.refuse = undefined));

  const answer = await answerOf(invoiceRoute);
  assert.deepEqual([answer.ok, answer.sent, answer.failed], [false, 0, 1]);
  assert.equal((await invoiceNow(invoice.id)).reminderCount, 0);
  assert.equal((await db.select().from(notifications)).length, 0);
});

const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ");

test("the reminder asks what is still open, and has the invoice with it", async (t) => {
  settings(t, "INVOICE_REMINDERS", "ENABLED", "SEND");
  const user = await makeUser({ kind: "client" });
  const { client, invoice } = await overdueInvoice(5, { seller: sellerFrom(COMPANY), issuedAt: new Date(), totalCents: 45_965 });
  await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
  await registerPayment({ invoiceId: invoice.id, amountCents: 20_000, receivedOn: "2026-10-01", actorUserId: user.id });
  await answerOf(invoiceRoute);
  const [mail] = mails as { html: string; attachments?: { filename: string; content: string }[] }[];
  assert.match(words(mail!.html), new RegExp(`Van factuur ${invoice.number} staat nog € 259,65 open, van het totaal van € 459,65\\. .*Je vindt de factuur als PDF bij deze mail`));
  assert.deepEqual(mail!.attachments!.map((file) => file.filename), [`factuur-${invoice.number}.pdf`]);
  assert.match(Buffer.from(mail!.attachments![0]!.content, "base64").toString("latin1"), /^%PDF/);
  const [bell] = await db.select().from(notifications).where(eq(notifications.userId, user.id));
  assert.match(bell!.body!, /^€ 259,65/);
  assert.equal(bell!.actionUrl, `/client/invoices/${invoice.id}`);
});

test("an invoice without a PDF is chased all the same, and the mail speaks of none", async (t) => {
  settings(t, "INVOICE_REMINDERS", "ENABLED", "SEND");
  const { invoice } = await overdueInvoice(5);
  await answerOf(invoiceRoute);
  const [mail] = mails as { html: string; attachments?: unknown[] }[];
  assert.match(words(mail!.html), new RegExp(`Factuur ${invoice.number} van € 121,00 verviel op`));
  assert.ok(!mail!.html.includes("PDF") && !mail!.attachments?.length);
});

test("an invoice that needs a person rings the office once, and only when sending is on", async (t) => {
  const owner = await signIn({ role: "owner" });
  const { invoice: chased, client } = await overdueInvoice(30, { reminderCount: 3 });
  const { invoice: old } = await overdueInvoice(200);
  await overdueInvoice(5);
  const bells = () => db.select().from(notifications).where(eq(notifications.userId, owner.id));

  settings(t, "INVOICE_REMINDERS", "ENABLED");
  assert.deepEqual((await answerOf(invoiceRoute)).handmatigOppakken, [chased.number]);
  assert.deepEqual(await bells(), []);

  settings(t, "INVOICE_REMINDERS", "ENABLED", "SEND");
  assert.equal((await answerOf(invoiceRoute)).gemeld, 2);
  const rung = await bells();
  assert.deepEqual(rung.map((bell) => bell.entityId).sort(), [chased.id, old.id].sort());
  const about = rung.find((bell) => bell.entityId === chased.id)!;
  assert.equal(about.title, `Factuur ${chased.number} van ${client.companyName}: neem zelf contact op`);
  assert.equal(about.actionUrl, `/admin/business/invoices/${chased.id}`);
  assert.ok(rung.every((bell) => !/€|\d+,\d\d/.test(`${bell.title} ${bell.body}`)), "whoever hears it may not be allowed to see amounts");

  assert.equal((await answerOf(invoiceRoute)).gemeld, 0, "not every day");
  await db.update(notifications).set({ createdAt: new Date(Date.now() - 31 * DAY) });
  assert.equal((await answerOf(invoiceRoute)).gemeld, 2, "again after a month");
});

test("the due date in the mail is the Dutch one", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T09:00:00Z") });
  settings(t, "INVOICE_REMINDERS", "ENABLED", "SEND");
  await overdueInvoice(0, { dueDate: new Date("2026-11-30T23:30:00Z") });
  await answerOf(invoiceRoute);
  assert.match(mails[0]!.html, /1 december 2026/);
});

/** An offer nobody answered, for a shift next month. */
async function lapsedOffer(days: number) {
  const job = await makeJob({ shift: { startsAt: new Date(Date.now() + 30 * DAY) }, placement: { status: "proposed" } });
  await db
    .update(placements)
    .set({ expiresAt: new Date(Date.now() - days * DAY) })
    .where(eq(placements.id, job.placement.id));
  return job;
}

test("the owner hears about offers that lapsed lately, at most twenty at a time", async (t) => {
  settings(t, "OFFER_EXPIRY_SWEEP", "ENABLED");
  await signIn({ role: "owner" });
  for (let i = 0; i < 22; i++) await lapsedOffer(1);
  const { placement: old } = await lapsedOffer(40);

  const trial = await answerOf(offerRoute);
  assert.deepEqual([trial.wouldSend, trial.tooOld, trial.overLimit], [20, 1, 2]);
  assert.match(trial.skipped, /OFFER_EXPIRY_SWEEP_SEND/);
  assert.match(trial.who[0].melding.body, /^Sous-chef bij Hotel/);
  const bells = () => db.select().from(notifications);
  assert.equal((await bells()).length, 0);

  settings(t, "OFFER_EXPIRY_SWEEP", "ENABLED", "SEND");
  assert.equal((await answerOf(offerRoute)).sent, 20);
  assert.equal((await answerOf(offerRoute)).sent, 2);
  assert.equal((await answerOf(offerRoute)).sent, 0);
  assert.equal((await bells()).length, 22);
  assert.ok(!(await bells()).some((b) => b.entityId === old.id));
});

/** A confirmed shift of a chef with a login. The clock stands at 09:00 Dutch time. */
async function shiftIn(hours: number) {
  const job = await makeJob({ shift: { startsAt: new Date(Date.now() + hours * HOUR) } });
  const user = await makeUser({ kind: "chef" });
  await db.update(chefs).set({ userId: user.id }).where(eq(chefs.id, job.chef.id));
  return { ...job, user };
}
const bellsOf = async (userId: string) =>
  (await db.select().from(notifications).where(eq(notifications.userId, userId))).map((n) => `${n.title} ${n.body}`);

test("a chef gets a shift reminder at its moment, not hours after it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T08:00:00Z") });
  const tomorrow = await shiftIn(23);
  const tonight = await shiftIn(9);
  const soon = await shiftIn(2);

  settings(t, "SHIFT_REMINDERS", "ENABLED");
  const trial = await answerOf(shiftRoute);
  assert.deepEqual([trial.found, trial.tooOld, trial.wouldSend], [3, 1, 2]);
  assert.deepEqual(trial.who.map((w: { chef: string }) => w.chef), [soon.chef.fullName, tomorrow.chef.fullName]);
  assert.equal((await db.select().from(notifications)).length, 0);

  settings(t, "SHIFT_REMINDERS", "ENABLED", "SEND");
  assert.equal((await answerOf(shiftRoute)).sent, 2);
  assert.match((await bellsOf(tomorrow.user.id))[0]!, /^Morgen: .* Sous-chef om 08:00\. Tot morgen!$/);
  assert.match((await bellsOf(soon.user.id))[0]!, /^Over ~2 uur: .* om 11:00/);
  assert.deepEqual(await bellsOf(tonight.user.id), []);
  assert.equal((await answerOf(shiftRoute)).sent, 0, "each reminder goes out once");
});

test("a reminder that did not reach the chef is tried again with the next run", async (t) => {
  settings(t, "SHIFT_REMINDERS", "ENABLED", "SEND");
  const { user } = await shiftIn(1.5);
  await db.execute(sql`alter table notifications add constraint bell_is_down check (false) not valid`);
  t.after(() => db.execute(sql`alter table notifications drop constraint if exists bell_is_down`));
  const down = await answerOf(shiftRoute);
  assert.deepEqual([down.ok, down.sent, down.failed], [false, 0, 1]);

  await db.execute(sql`alter table notifications drop constraint bell_is_down`);
  assert.equal((await answerOf(shiftRoute)).sent, 1);
  assert.equal((await bellsOf(user.id)).length, 1);
});

test("a reminder in the night speaks of today, not of tomorrow", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T01:00:00Z") });
  settings(t, "SHIFT_REMINDERS", "ENABLED", "SEND");
  const late = await shiftIn(20);
  await answerOf(shiftRoute);
  assert.match((await bellsOf(late.user.id))[0]!, /^Vandaag: .* om 22:00/);
});
