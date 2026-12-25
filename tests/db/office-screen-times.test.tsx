/** What the office reads on a screen or in a file is Dutch time, and a day runs from Dutch midnight. */
import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import TwoFactorPage from "@/app/(admin)/admin/account/2fa/page";
import AgendaPage from "@/app/(admin)/admin/business/agenda/page";
import MessagesPage from "@/app/(admin)/admin/business/berichten/page";
import BetalingenPage from "@/app/(admin)/admin/business/betalingen/page";
import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import HoursPage from "@/app/(admin)/admin/business/hours/page";
import InboxDetailPage from "@/app/(admin)/admin/business/inbox/[kind]/[id]/page";
import InboxPage from "@/app/(admin)/admin/business/inbox/page";
import OutboxPage from "@/app/(admin)/admin/business/integrations/outbox/page";
import { GET as invoicesCsv } from "@/app/(admin)/admin/business/invoices/export.csv/route";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import DashboardPage from "@/app/(admin)/admin/business/page";
import { GET as payrollCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
import PayrollPage from "@/app/(admin)/admin/business/payroll/page";
import RemindersPage from "@/app/(admin)/admin/business/reminders/page";
import RosterPage from "@/app/(admin)/admin/business/roster/page";
import PlanbordPage from "@/app/(admin)/admin/business/roster/planbord/page";
import DisputePage from "@/app/(admin)/admin/business/shifts/[id]/dispute/page";
import ShiftPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import ShiftsPage from "@/app/(admin)/admin/business/shifts/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import AuditPage from "@/app/(admin)/admin/system/audit/page";
import ErrorsPage from "@/app/(admin)/admin/system/errors/page";
import SystemPage from "@/app/(admin)/admin/system/page";
import PrivacyRequestPage from "@/app/(admin)/admin/system/privacy-requests/[id]/page";
import PrivacyRequestsPage from "@/app/(admin)/admin/system/privacy-requests/page";
import UserPage from "@/app/(admin)/admin/system/users/[id]/page";
import UsersPage from "@/app/(admin)/admin/system/users/page";
import WebhookPage from "@/app/(admin)/admin/system/webhooks/[id]/page";
import WebhooksPage from "@/app/(admin)/admin/system/webhooks/page";
import { DaglijstCard } from "@/components/dashboard/DaglijstCard";
import { TrustTimeline } from "@/components/hours/TrustTimeline";
import { encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import {
  agendaEvents, auditLog, chefDocuments, chefInvoices, clientDocuments, clientShiftChangeRequests, clientSubmissions,
  errorLog, inboundMessages, integrationOutbox, invoices, payrollBatches, payrollBatchLines, placements,
  privacyRequestMessages, privacyRequests, reminderRules, webhooksReceived,
} from "@/lib/db/schema";
import { dutchInputValue, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const search = (query: Record<string, string> = {}) => ({ searchParams: Promise.resolve(query) as Promise<never> });
const params = (id: string) => ({ params: Promise.resolve({ id }), ...search() });
const html = async (page: unknown) => show((await page) as never, "/admin/business");
const read = async (page: unknown) => words(await html(page));

/** Stand still at a Dutch time, without stopping the timers of the database. */
function at(t: TestContext, day: string, time: string) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
}

afterEach(() => {
  process.env.TZ = "UTC";
});

/* ----- a moment on a screen ------------------------------------------------ */

test("a shift just after midnight stands on its own day everywhere in the office", async (t) => {
  at(t, "2027-07-08", "12:00");
  await signIn({ role: "owner" });
  const start = dutch("2027-07-10", "00:30");
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: start } });
  await makeHours({
    clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id, status: "client_signed", startedAt: start,
  });
  await db.insert(clientShiftChangeRequests).values({ shiftId: shift.id, clientId: client.id, kind: "change", reason: "Later" });

  assert.match(await read(ShiftsPage(search())), /za 10 jul · 00:30–08:30/);
  assert.match(await read(ShiftPage(params(shift.id))), /zaterdag 10 juli, 00:30–08:30/);
  assert.match(await read(ClientPage(params(client.id))), /za 10 jul · 00:30–08:30/);
  assert.match(await read(HoursPage(search())), /10 jul /);
  assert.match(await read(InboxPage(search({ tab: "wijzigingen" }))), /· 10 jul →/);
  const open = { shiftId: shift.id, chefId: chef.id, chefName: "Chef", companyName: "Hotel", roleNeeded: "sous_chef", startsAt: start };
  const card = DaglijstCard({ opportunities: [open] as never, reactivationChefs: { rows: [], total: 0 }, quietClients: { rows: [], total: 0 } });
  assert.match(await read(card), /za 10 jul/);
});

test("a shift of a day or longer shows the day it ends as well", async () => {
  await signIn({ role: "owner" });
  const long = await makeShift({
    clientId: (await makeClient()).id, startsAt: dutch("2027-07-10", "08:00"), endsAt: dutch("2027-07-11", "10:00"),
  });
  assert.match(await read(ShiftPage(params(long.id))), /zaterdag 10 juli, 08:00 – zondag 11 juli, 10:00/);
});

test("what was done just after midnight carries that day and time", async () => {
  await signIn({ role: "super_admin" });
  const night = dutch("2027-01-01", "00:15");
  const client = await makeClient({ joinedAt: night });
  const chef = await makeChef({ joinedAt: night });
  await db.insert(auditLog).values({ action: "shifts.update", resource: "shifts", createdAt: night });
  await db.insert(clientSubmissions).values({ externalId: "f-1", contactName: "Aanvrager", rawPayload: {}, createdAt: night });

  assert.match(await read(ClientPage(params(client.id))), /Toegevoegd 1 januari 2027/);
  assert.match(await read(ChefPage(params(chef.id))), /Toegevoegd 1 januari 2027/);
  assert.match(await read(AuditPage(search())), /1-1-2027, 00:15:00/);
  assert.match(await read(InboxPage(search({ tab: "klanten" }))), /01-01-2027,? 00:15/);
  const steps = [{ key: "client", label: "Klant", state: "done", at: night }] as never;
  assert.match(await read(TrustTimeline({ steps })), /✓ 1 jan/);
});

test("every office screen tells the same Dutch time, wherever its server runs", async (t) => {
  at(t, "2027-07-08", "12:00");
  const night = dutch("2027-07-10", "00:15");
  const user = await signIn({ role: "super_admin", user: { totpEnabled: true, totpEnrolledAt: night, createdAt: night } });
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: night }, placement: { status: "completed" } });
  const chefId = chef.id;
  const hours = await makeHours({
    clientId: client.id, chefId, shiftId: shift.id, placementId: placement.id, startedAt: night, submittedAt: night, status: "client_signed",
  });
  await db.insert(clientDocuments).values({ clientId: client.id, filename: "rie.pdf", r2Key: "c/1", createdAt: night });
  await db.insert(chefDocuments).values({ chefId, filename: "vog.pdf", r2Key: "k/1", createdAt: night });
  await db.insert(agendaEvents).values({ type: "intake_call", title: "Kennismaking", startsAt: night });
  await db.insert(inboundMessages).values({ fromEmail: "vraag@test.invalid", createdAt: night });
  await db.insert(errorLog).values({ message: "Fout", createdAt: night });
  await db.insert(reminderRules).values({ name: "Papieren", triggerType: "custom_date", lastRunAt: night });
  await db.insert(integrationOutbox).values({
    provider: "payingit", eventType: "x", entityType: "x", entityId: "x", payloadJson: {}, idempotencyKey: "x", nextAttemptAt: night,
  });
  const [intake] = await db
    .insert(clientSubmissions)
    .values({ externalId: "f-2", rawPayload: {}, createdAt: night, triagedAt: night })
    .returning();
  const [hook] = await db.insert(webhooksReceived).values({ source: "jotform", payload: {}, createdAt: night, processedAt: night }).returning();
  const { id: privacyRequestId } = await askForData(dutch("2027-08-01", "00:15"));
  await db.insert(privacyRequestMessages).values({ privacyRequestId, direction: "inbound", channel: "email", body: "Vraag", createdAt: night });

  const intakePage = () => InboxDetailPage({ params: Promise.resolve({ kind: "client", id: intake!.id }), ...search() });
  for (const [name, page, text] of [
    ["two-factor", () => TwoFactorPage(), /10-7-2027, 00:15:00/],
    ["agenda", () => AgendaPage(search()), /Zaterdag 10 juli .*00:15 Kennismaking/],
    ["messages", () => MessagesPage(search()), /10 jul,? 00:15/],
    ["hours", () => HoursDetailPage(params(hours.id)), /zaterdag 10 juli ·.* Gepland 00:15 – 08:15 Ingevuld 00:15 – 08:15/],
    ["one intake", intakePage, /Ontvangen 10-07-2027,? 00:15 .*in behandeling sinds 10-7-2027, 00:15:00/],
    ["outbox", () => OutboxPage(), /10 jul,? 00:15/],
    ["reminders", () => RemindersPage(search()), /Laatst uitgevoerd: 10-7-2027, 00:15:00/],
    ["roster of a day", () => RosterPage(search({ view: "day", date: "2027-07-10" })), /00:15/],
    ["roster of a week", () => RosterPage(search({ view: "week", date: "2027-07-10" })), /Hotel \d+ · · · · · 0\/1 \+1 · 0\/1/],
    ["plan board", () => PlanbordPage(search({ week: "2027-07-10" })), /00:15/],
    ["planning", () => PlanningPage(search()), /./],
    ["was the chef there", () => DisputePage(params(shift.id)), /10 jul,? 00:15\..*Ja · 10 jul,? 00:15/],
    ["client", () => ClientPage(params(client.id)), /10 jul 2027/],
    ["chef", () => ChefPage(params(chefId)), /Laatst gewerkt 10 jul 2027 .*vog\.pdf Overig · 10-7-2027/],
    ["errors", () => ErrorsPage(), /10-7-2027, 00:15:00/],
    ["system", () => SystemPage(), /10 jul,? 00:15/],
    ["privacy request", () => PrivacyRequestPage(params(privacyRequestId)), /Uiterlijk: 1 augustus 2027.*10-7-2027, 00:15:00/],
    ["users", () => UsersPage(search()), /./],
    ["one user", () => UserPage(params(user.id)), /Aangemaakt op 10-7-2027, 00:15:00 .*Actief sinds 10-7-2027, 00:15:00/],
    ["webhooks", () => WebhooksPage(), /10-7-2027, 00:15:00 .*00:15:00/],
    ["one webhook", () => WebhookPage(params(hook!.id)), /Ontvangen 10-7-2027, 00:15:00 · verwerkt 00:15:00/],
    ["dashboard", () => DashboardPage(search()), /Donderdag 8 juli/],
  ] as const) {
    process.env.TZ = "Asia/Tokyo";
    const tokyo = await html(page());
    process.env.TZ = "UTC";
    assert.match(words(tokyo), text, name);
    assert.equal(words(await html(page())), words(tokyo), name);
  }
});

/* ----- invoices and payroll ------------------------------------------------ */

const dateFields = (page: string) => [...page.matchAll(/<input[^>]*type="date"[^>]*>/g)].map((m) => m[0].match(/value="([^"]*)"/)?.[1]);

test("in the first hour of the year the forms offer the month before, and the next bank day", async (t) => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ employmentType: "zzp", ibanEncrypted: await encryptPii("NL91ABNA0417164300") });
  await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 50_000, status: "approved", reference: "F-1", submittedAt: new Date() });
  at(t, "2027-01-01", "00:30");
  assert.deepEqual(dateFields(await html(InvoicesPage(search()))), ["2026-12-01", "2026-12-31"]);
  assert.deepEqual(dateFields(await html(PayrollPage(search()))), ["2026-12-01", "2026-12-31"]);
  assert.deepEqual(dateFields(await html(BetalingenPage(search()))), ["2027-01-04"]);
});

test("the days of an invoice stay what they are; sent and paid are moments", async () => {
  await signIn({ role: "owner" });
  const day = (key: string) => new Date(`${key}T00:00:00Z`);
  const [invoice] = await db
    .insert(invoices)
    .values({
      number: "2027-0001", clientId: (await makeClient()).id, billToName: "Hotel", status: "paid",
      periodStart: day("2027-06-01"), periodEnd: day("2027-06-30"), issueDate: day("2027-07-01"), dueDate: day("2027-07-15"),
      sentAt: dutch("2027-07-02", "00:20"), paidAt: dutch("2027-07-10", "17:00"),
    })
    .returning();
  const page = await read(InvoicePage(params(invoice!.id)));
  assert.match(page, /1 juni 2027 – 30 juni 2027/);
  assert.match(page, /Factuurdatum 1 juli 2027 Vervaldatum 15 juli 2027 Verstuurd 2 juli 2027 Betaald 10 juli 2027/);
  assert.match(await read(InvoicesPage(search())), /1 jun 2027 – 30 jun 2027 · Vervalt 15 jul 2027/);

  const file = await (await invoicesCsv(new Request("https://app.test.invalid"))).text();
  assert.match(file, /2027-06-01;2027-06-30;2027-07-01;2027-07-15;/);
  assert.match(file, /;2027-07-02 00:20;2027-07-10 17:00;/);
});

test("the payroll file has the Dutch day and times of a shift", async () => {
  await signIn({ role: "owner" });
  const start = dutch("2027-07-10", "00:30");
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: start } });
  const hours = await makeHours({ clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id, startedAt: start });
  const [batch] = await db
    .insert(payrollBatches)
    .values({ periodStart: new Date("2027-07-01T00:00:00Z"), periodEnd: new Date("2027-07-31T23:59:59Z"), exportedAt: dutch("2027-08-01", "00:10") })
    .returning();
  await db.insert(payrollBatchLines).values({ batchId: batch!.id, shiftHoursId: hours.id, amountCents: 22_400, clientAmountCents: 32_000 });
  const file = await (await payrollCsv(new Request("https://app.test.invalid"), params(batch!.id))).text();
  assert.match(file, /;2027-07-10;2027-07-10 00:30;2027-07-10 08:30;/);
  // Batches of before hold the last second of the period.
  assert.match(await read(PayrollPage(search())), /Batch · 1 jul 2027 – 31 jul 2027 .* Geëxporteerd op 1 aug 2027/);
});

/* ----- privacy requests ---------------------------------------------------- */

const askForData = async (dueDate: Date) =>
  (await db.insert(privacyRequests).values({ type: "access", requesterName: "Aanvrager", requesterEmail: "vraag@test.invalid", dueDate }).returning())[0]!;

test("a privacy request is on time through its last day", async (t) => {
  await signIn({ role: "super_admin" });
  await askForData(dutch("2027-07-10", "09:00"));
  const list = () => read(PrivacyRequestsPage(search()));
  for (const [day, time, left] of [
    ["2027-07-02", "23:30", "nog 8 dagen"],
    ["2027-07-09", "00:30", "nog 1 dag "],
    ["2027-07-10", "23:30", "uiterlijk vandaag"],
    ["2027-07-11", "00:30", "1 dag te laat"],
  ] as const) {
    at(t, day, time);
    assert.ok((await list()).includes(left), `${day} ${time}`);
  }
  assert.match(await read(SystemPage()), /1 privacyverzoek over tijd/);
  at(t, "2027-07-10", "23:30");
  assert.match(await read(SystemPage()), /1 privacyverzoek binnen 7 dagen/);
});

test("a longer term lasts until the end of the day that was picked", async (t) => {
  await signIn({ role: "super_admin" });
  const { id } = await askForData(dutch("2027-07-10", "09:00"));
  at(t, "2027-07-08", "12:00");
  const form = new FormData();
  form.set("newDueDate", "2027-08-20");
  form.set("reason", "Veel gegevens");
  await redirectOf(actionOf(await PrivacyRequestPage(params(id)), { button: "Verleng" })(form));
  const [saved] = await db.select().from(privacyRequests).where(eq(privacyRequests.id, id));
  assert.equal(dutchInputValue(saved!.dueDate), "2027-08-20T23:59");
  assert.match(await read(PrivacyRequestPage(params(id))), /Uiterlijk: 20 augustus 2027/);
});

/* ----- the dashboard and planning ------------------------------------------ */

const dashboard = () => read(DashboardPage(search()));

test("today and tomorrow are Dutch days, also when one has 23 or 25 hours", async (t) => {
  await signIn({ role: "owner" });
  const clientId = (await makeClient()).id;
  for (const [day, time] of [
    ["2027-03-27", "20:00"], ["2027-03-28", "20:00"], ["2027-10-30", "20:00"], ["2027-10-31", "20:00"], ["2027-11-01", "00:15"], ["2027-07-10", "00:15"],
  ] as const) await makeShift({ clientId, startsAt: dutch(day, time) });

  for (const [day, time, today, tomorrow] of [
    ["2027-03-27", "23:30", "Zaterdag 27 maart", "Zondag 28 maart"],
    ["2027-10-31", "00:15", "Zondag 31 oktober", "Maandag 1 november"],
    ["2027-10-30", "23:45", "Zaterdag 30 oktober", "Zondag 31 oktober"],
    ["2027-07-09", "00:10", "Vrijdag 9 juli", "Zaterdag 10 juli"],
  ] as const) {
    at(t, day, time);
    const page = await dashboard();
    assert.ok(page.includes(`Vandaag ${today}`), `${day} ${time}: today`);
    assert.ok(page.includes(`Morgen ${tomorrow}`), `${day} ${time}: tomorrow`);
    assert.ok(page.includes(`Morgen · ${tomorrow}`), `${day} ${time}: the table of tomorrow`);
  }
});

test("this week on the dashboard runs from Monday through Sunday", async (t) => {
  await signIn({ role: "owner" });
  const clientId = (await makeClient()).id;
  const on = async (day: string, time: string, status: "open" | "cancelled" = "open") =>
    makeShift({ clientId, status, startsAt: dutch(day, time) });
  await on("2027-07-04", "23:30"); // Sunday of the week before
  await on("2027-07-05", "00:15"); // Monday
  const wednesday = await on("2027-07-07", "17:00");
  await on("2027-07-11", "23:30"); // Sunday
  await on("2027-07-08", "17:00", "cancelled");
  await on("2027-07-12", "00:15"); // the next Monday
  for (const confirmedAt of [dutch("2027-07-04", "23:30"), dutch("2027-07-05", "00:15")]) {
    await makePlacement({ shiftId: wednesday.id, chefId: (await makeChef()).id, confirmedAt });
  }
  at(t, "2027-07-08", "12:00");
  const page = await dashboard();
  assert.match(page, /Diensten · deze week 3 /);
  assert.match(page, /Bevestigd 1 deze week/);
});

test("a finished shift of today still counts as filled, and its chef is not free", async (t) => {
  await signIn({ role: "owner" });
  at(t, "2027-07-08", "18:00");
  const { chef, client } = await makeJob({
    shift: { startsAt: dutch("2027-07-08", "08:00"), status: "completed" }, placement: { status: "completed" },
  });
  // Said yes, not confirmed yet; and a request the office has not taken on.
  const open = await makeShift({ clientId: client.id, startsAt: dutch("2027-07-08", "19:00"), clientRateCents: 5000 });
  await makePlacement({ shiftId: open.id, chefId: (await makeChef()).id, status: "accepted" });
  await makeShift({ clientId: client.id, startsAt: dutch("2027-07-08", "20:00"), status: "request", clientRateCents: 5000 });
  const page = await dashboard();
  assert.match(page, /1 \/ 2 ingevuld 50% bezetting/);
  assert.match(page, /19:00–03:00 .* Niet ingevuld 0 \/ 1 /);
  assert.match(page, /€\s?400,00 omzet loopt risico — 1 onvervulde dienst /);
  const free = page.slice(page.indexOf("Vrij vandaag"));
  assert.ok(!free.slice(0, 200).includes(chef.fullName));
});

test("a document that expires counts from thirty days before through its last day", async (t) => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ fullName: "Chef Papier" });
  await db.insert(chefDocuments).values({ chefId: chef.id, filename: "vog.pdf", r2Key: "k/2", expiresAt: new Date("2027-04-10T00:00:00Z") });
  for (const [day, time, shown] of [
    ["2027-03-10", "23:45", false],
    ["2027-03-11", "00:15", true],
    ["2027-04-10", "00:15", true],
    ["2027-04-10", "23:45", true],
    ["2027-04-11", "00:15", false],
  ] as const) {
    at(t, day, time);
    const page = await dashboard();
    assert.equal(/1 document verloopt binnen 30 dagen/.test(page), shown, `${day} ${time}`);
    if (shown) assert.match(page, /eerste: Chef Papier \(10 apr\)/);
  }
});

test("filling the coming week stops at midnight after seven days", async (t) => {
  await signIn({ role: "owner" });
  await makeChef({ vakniveau: "sous_chef", city: "Amsterdam" });
  at(t, "2027-03-25", "18:00");
  const clientId = (await makeClient()).id;
  const last = await makeShift({ clientId, startsAt: dutch("2027-03-31", "23:30") });
  const later = await makeShift({ clientId, startsAt: dutch("2027-04-01", "08:00") });
  await redirectOf(actionOf(await PlanningPage(search()), { button: "Vul de week automatisch" })(new FormData()));
  const filled = (await db.select().from(placements)).map((p) => p.shiftId);
  assert.deepEqual(filled, [last.id]);
  assert.ok(!filled.includes(later.id));
});
