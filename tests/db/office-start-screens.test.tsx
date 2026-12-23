/** The two start screens of the office: Vandaag and Planning. Who gets a link, and what is counted. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import DashboardPage from "@/app/(admin)/admin/business/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import { db } from "@/lib/db/client";
import { chefDocuments, clientSubmissions, inboundMessages, payrollBatches } from "@/lib/db/schema";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makeShift, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const search = { searchParams: Promise.resolve({}) };
const vandaag = async () => show(await DashboardPage(search), "/admin/business");
const planning = async () => show(await PlanningPage(search), "/admin/planning");
const links = (html: string) => [...html.matchAll(/<a [^>]*href="(\/admin[^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));

function at(t: TestContext, day: string, time: string) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
}

/** Something for every block of Vandaag, on Thursday 8 July 2027. */
async function busyDay() {
  const open = await makeShift({ clientId: (await makeClient()).id, startsAt: dutch("2027-07-08", "18:00"), clientRateCents: 4500 });
  const { client, chef, shift, placement } = await makeJob({
    shift: { startsAt: dutch("2027-07-09", "18:00") },
    placement: { confirmedAt: dutch("2027-07-07", "10:00") },
  });
  const chefId = chef.id;
  const worked = { placementId: placement.id, shiftId: shift.id, chefId, clientId: client.id };
  await makeHours({ ...worked, adminApprovedAt: dutch("2027-07-06", "10:00") });
  const signed = await makeJob({ shift: { startsAt: dutch("2027-07-01", "18:00") }, placement: { status: "completed" } });
  await makeHours({
    placementId: signed.placement.id, shiftId: signed.shift.id, chefId: signed.chef.id, clientId: signed.client.id, status: "client_signed",
  });
  // On the call list, with a birthday this week and papers that run out.
  const free = await makeChef({ availableForEmergency: true, dateOfBirth: "1990-07-09", joinedAt: dutch("2027-01-01", "12:00") });
  await db.insert(chefDocuments).values({ chefId: free.id, filename: "vog.pdf", r2Key: "k/1", expiresAt: new Date("2027-07-20T00:00:00Z") });
  await db.insert(clientSubmissions).values({ externalId: "f-1", rawPayload: {}, createdAt: dutch("2027-07-07", "10:00") });
  return { open, free };
}

test("somebody who only sees Vandaag gets no link to a page that sends him away", async (t) => {
  at(t, "2027-07-08", "12:00");
  const { open, free } = await busyDay();
  await signIn({ role: "meekijker", grants: ["cockpit.read"] });
  const html = await vandaag();
  assert.deepEqual(
    links(html).filter((href) => !/^\/admin\/business(\?drawer=.*|\/reporting)?$/.test(href)),
    [],
  );
  const text = words(html);
  // What is on the screen stays, only without the link.
  assert.ok(text.includes(free.fullName));
  assert.match(text, /1 aanmelding of aanvraag in de inbox/);
  assert.match(text, /omzet loopt risico/);
  assert.match(text, /goedgekeurde uren te factureren/);
  assert.ok(links(html).includes(`/admin/business?drawer=open-shift&shiftId=${open.id}`), "a drawer is part of this page");
  assert.doesNotMatch(text, /Nieuwe shift|Vastleggen|Maak facturen|Naar inbox|Bekijk volledig rooster/);
});

test("one right more gives the links of that right", async (t) => {
  at(t, "2027-07-08", "12:00");
  await busyDay();
  await signIn({ role: "meekijker", grants: ["cockpit.read", "roster.read", "chefs.read"] });
  const seen = links(await vandaag());
  assert.ok(seen.includes("/admin/business/roster"));
  assert.ok(seen.includes("/admin/business/chefs"));
  assert.ok(!seen.some((href) => /\/admin\/business\/(chefs|shifts)\/./.test(href)), "looking at the list is not opening a chef");
});

test("the owner has every link of Vandaag", async (t) => {
  at(t, "2027-07-08", "12:00");
  const { open, free } = await busyDay();
  await signIn({ role: "owner" });
  const html = await vandaag();
  const seen = links(html);
  for (const page of [
    "/admin/planning",
    ...["spoed", "shifts/new", "templates", "chefs", "inbox", "payroll", "roster", "invoices", "shifts", "hours?filter=wacht_op_mij"].map((p) => `/admin/business/${p}`),
    `/admin/business/shifts/${open.id}`,
    `/admin/business/chefs/${free.id}`,
  ]) {
    assert.ok(seen.includes(page), page);
  }
  assert.match(words(html), /Vastleggen/);
  assert.match(words(html), /Omzet & tariefmarge/);
});

test("a client who asked in the portal waits on Vandaag until the office decides, however long ago", async (t) => {
  at(t, "2027-07-08", "12:00");
  await signIn({ role: "owner" });
  const client = await makeClient();
  const ask = (externalId: string, status: "new" | "triaged" | "converted", day: string) =>
    db.insert(clientSubmissions).values({
      externalId, source: "client_portal", clientId: client.id, rawPayload: {}, status, createdAt: dutch(day, "10:00"),
    });
  await ask("p-0", "converted", "2027-07-07");
  assert.doesNotMatch(words(await vandaag()), /van bestaande klanten/);
  await ask("p-1", "triaged", "2027-05-01");
  await ask("p-2", "new", "2027-07-07");
  await db.insert(clientSubmissions).values({ externalId: "f-1", rawPayload: {}, createdAt: dutch("2027-07-07", "10:00") });
  const text = words(await vandaag());
  assert.match(text, /3 aanmeldingen en aanvragen in de inbox/);
  assert.match(text, /0 chef · 1 nieuwe klant · 2 van bestaande klanten/);
});

test("a cancelled shift waits for nobody on Vandaag", async (t) => {
  at(t, "2027-07-08", "12:00");
  await signIn({ role: "owner" });
  const job = (status: "open" | "cancelled", placement: "proposed" | "accepted") =>
    makeJob({ shift: { status, startsAt: dutch("2027-07-20", "18:00") }, placement: { status: placement } });
  await job("cancelled", "proposed");
  await job("cancelled", "accepted");
  assert.doesNotMatch(words(await vandaag()), /voorgesteld|op bevestiging/);
  await job("open", "proposed");
  await job("open", "accepted");
  const text = words(await vandaag());
  assert.match(text, /1 chef voorgesteld/);
  assert.match(text, /1 shift wacht op bevestiging/);
});

test("the last payroll export is the day a batch went out, and a cancelled batch is none", async (t) => {
  at(t, "2027-07-08", "12:00");
  await signIn({ role: "owner" });
  const batch = (status: "draft" | "exported" | "void", createdAt: Date, exportedAt: Date | null) =>
    db.insert(payrollBatches).values({
      status, createdAt, exportedAt, periodStart: new Date("2027-06-01T00:00:00Z"), periodEnd: new Date("2027-06-30T00:00:00Z"),
    });
  await batch("draft", dutch("2027-07-07", "10:00"), null);
  await batch("void", dutch("2027-07-05", "10:00"), dutch("2027-07-06", "10:00"));
  assert.doesNotMatch(words(await vandaag()), /payroll-export/);
  await batch("exported", dutch("2027-07-01", "10:00"), dutch("2027-07-03", "00:30"));
  assert.match(words(await vandaag()), /Laatste payroll-export 3 jul/);
});

test("Planning says which days a figure is about", async (t) => {
  at(t, "2027-07-08", "12:00");
  await signIn({ role: "planner" });
  await makeShift({ clientId: (await makeClient()).id, startsAt: dutch("2027-07-24", "18:00"), headcount: 2 });
  const text = words(await planning());
  assert.match(text, /Open · komende 7 dagen/);
  // This week and the two whole weeks after it end on Sunday 25 July.
  assert.match(text, /tekort t\/m 25 jul: wk 29 2×/);
  for (const label of ["Intake · laatste 7 dagen", "Bezetting · laatste 30 dagen", "Mediane reactietijd · laatste 30 dagen"]) {
    assert.match(text, new RegExp(`${label}.*?tot en met gisteren`));
  }
});

for (const [role, says, link] of [
  ["owner", "", true],
  ["planner", "De eigenaar handelt dit af", false],
] as const) {
  test(`a complaint by mail on Planning, for the ${role}: ${link ? "a link to the mail" : "who handles it"}`, async () => {
    await db.insert(inboundMessages).values({ fromEmail: "gast@test.invalid", category: "complaint" });
    await signIn({ role });
    const html = await planning();
    assert.match(words(html), new RegExp(`Klacht van gast@test\\.invalid ${says}`));
    assert.equal(links(html).includes("/admin/business/berichten"), link);
  });
}
