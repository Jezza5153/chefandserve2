/** The two start screens of the office: Vandaag and Planning. Who gets a link, and what is counted. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import DashboardPage from "@/app/(admin)/admin/business/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import { db } from "@/lib/db/client";
import { chefAvailability, chefDocuments, clientSubmissions, inboundMessages, inboxAccess, inboxes, payrollBatches, ratings } from "@/lib/db/schema";
import { amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { actionOf, show, words } from "./_chef-portal";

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

test("a planner's own complaint is on Planning, however much newer mail there is in a mailbox of somebody else", async () => {
  const planner = await signIn({ role: "planner" });
  const mailbox = async (address: string) => (await db.insert(inboxes).values({ address, label: address }).returning())[0]!;
  const own = await mailbox("planning@test.invalid");
  await mailbox("directie@test.invalid");
  await db.insert(inboxAccess).values({ inboxId: own.id, userId: planner.id });
  const mail = (fromEmail: string, toEmail: string, category: "complaint" | "urgent" | "question", createdAt: Date) =>
    ({ fromEmail, toEmail, category, createdAt });
  const old = new Date(Date.now() - 86_400_000);
  await db.insert(inboundMessages).values([
    mail("gast@test.invalid", own.address, "complaint", old),
    mail("spoed@test.invalid", own.address, "urgent", new Date(old.getTime() + 1000)),
    ...Array.from({ length: 51 }, (_, i) => mail(`dicht${i}@test.invalid`, "directie@test.invalid", "complaint", new Date())),
    ...Array.from({ length: 51 }, () => mail("gewoon@test.invalid", own.address, "question", new Date())),
  ]);
  const text = words(await planning());
  assert.match(text, /Spoed van spoed@test\.invalid .*Klacht van gast@test\.invalid/, "the newest first");
  assert.doesNotMatch(text, /dicht\d|gewoon@/);
});

test("Planning says what stands in the way of a chef before the button, and asks for the reason there", async () => {
  await signIn({ role: "planner" });
  const startsAt = new Date(Date.now() + 30 * 3600_000);
  const client = await makeClient();
  const chef = await makeChef({ fullName: "Zei Ja", vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: client.id, startsAt });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  await makeChef({ fullName: "Kan Ook", vakniveau: "sous_chef" });
  const free = words(await planning());
  assert.match(free, /Bevestig /);
  assert.match(free, /Voorstel /);
  assert.doesNotMatch(free, /alleen met reden/);

  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date(`${amsterdamDayKey(startsAt)}T00:00:00Z`), available: false });
  const html = await planning();
  assert.match(words(html), /Zei Ja .*Bevestigen kan alleen met reden heeft [^:]* geblokkeerd: bel eerst of kies een andere chef/);
  const forms = html.match(/<form[\s\S]*?<\/form>/g)!.filter((f) => f.includes(placement.id));
  assert.equal(forms.length, 1, "no plain button next to it");
  assert.match(forms[0]!, /<input(?=[^>]*name="overrideReason")(?=[^>]*required)/);
});

test("a proposal from Planning that is refused goes on where a reason can be given", async () => {
  await signIn({ role: "planner" });
  const startsAt = new Date(Date.now() + 30 * 3600_000);
  const clientId = (await makeClient()).id;
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId, startsAt });
  const propose = actionOf(await PlanningPage(search), { button: "Voorstel" });
  await makePlacement({ shiftId: (await makeShift({ clientId, startsAt })).id, chefId: chef.id });
  const form = new FormData();
  form.set("shiftId", shift.id);
  form.set("chefId", chef.id);
  assert.equal(await redirectOf(propose(form)), `/admin/business/shifts/${shift.id}?err=geblokkeerd&chef=${chef.id}`);
});

test("filling the week from Planning says who was passed over and why", async () => {
  await signIn({ role: "planner" });
  const startsAt = new Date(Date.now() + 40 * 3600_000);
  const { id: clientId } = await makeClient();
  const night = await makeShift({ clientId, startsAt: new Date(startsAt.getTime() - 14 * 3600_000) });
  await makePlacement({ shiftId: night.id, chefId: (await makeChef({ vakniveau: "sous_chef" })).id });
  await makeShift({ clientId, startsAt });
  const url = await redirectOf(actionOf(await PlanningPage(search), { button: "Vul de week automatisch" })(new FormData()));
  const query = Object.fromEntries(new URL(url, "https://x.test").searchParams);
  const after = words(await show(await PlanningPage({ searchParams: Promise.resolve(query) }), "/admin/planning"));
  assert.match(after, /0 van 1 open plekken hebben nu een concept\. 1 chef overgeslagen: te weinig rust of te veel uren\./);
});

test("'Klaar voor jou' gives somebody who only sees Vandaag no link either, and says nothing twice", async (t) => {
  at(t, "2027-07-08", "12:00");
  const settings = env as { AI_PREPARED_ENABLED?: string };
  settings.AI_PREPARED_ENABLED = "true";
  t.after(() => void delete settings.AI_PREPARED_ENABLED);
  const { client, chef } = await makeJob({ shift: { startsAt: dutch("2027-07-01", "18:00") }, placement: { status: "completed" } });
  await db.insert(ratings).values({ clientId: client.id, chefId: chef.id, stars: 1, createdAt: dutch("2027-07-07", "10:00") });
  const noted = await makeChef();
  await db.insert(ratings).values({ chefId: noted.id, stars: 1, createdAt: dutch("2027-07-07", "10:00") });
  // Tomorrow, and open for two days: that is in the signals already.
  const near = await makeClient();
  await makeShift({ clientId: near.id, startsAt: dutch("2027-07-09", "18:00"), createdAt: dutch("2027-07-06", "10:00") });

  const block = async () => /Klaar voor jou<.*?<\/section>/.exec(await vandaag())![0];
  await signIn({ role: "meekijker", grants: ["cockpit.read"] });
  assert.ok(words(await block()).includes(`${client.companyName} gaf ${chef.fullName} 1 ster.`));
  assert.ok(!(await block()).includes(noted.fullName), "a low mark of the office itself is no call to make");
  assert.deepEqual(links(await block()), []);
  assert.ok(!(await block()).includes(near.companyName));
  assert.ok(words(await vandaag()).includes(near.companyName));
});
