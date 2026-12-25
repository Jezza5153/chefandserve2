/** Buttons and screens of the office that say what is really so: who was told, what waits, and why nothing happened. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";

import { setChecklistItemAction } from "@/app/(admin)/admin/business/agenda/_actions";
import AgendaPage from "@/app/(admin)/admin/business/agenda/page";
import DashboardPage from "@/app/(admin)/admin/business/page";
import ShiftPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import EmailsPage from "@/app/(admin)/admin/system/emails/page";
import UserPage from "@/app/(admin)/admin/system/users/[id]/page";
import UsersPage from "@/app/(admin)/admin/system/users/page";
import { GET as previewMail } from "@/app/api/admin/emails/[template]/route";
import { POST as viewAs } from "@/app/api/impersonate/[userId]/route";
import { db } from "@/lib/db/client";
import { agendaEvents, auditLog, chefSubmissions, clientSubmissions, users } from "@/lib/db/schema";
import { setChefDays } from "@/lib/domain/chef-availability";
import { requestChefDocumentUpload } from "@/lib/domain/chef-documents";
import { requestClientDocumentUpload } from "@/lib/domain/client-documents";
import { amsterdamDayKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, mails, mailService } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

type Query = Record<string, string>;
const search = (query: Query = {}) => ({ searchParams: Promise.resolve(query) });
const at = (id: string, query: Query = {}) => ({ params: Promise.resolve({ id }), ...search(query) });
const USERS = "/admin/system/users";
const NOBODY = "00000000-0000-4000-8000-000000000000";
const queryOf = (address: string): Query => Object.fromEntries(new URL(address, "https://x.test").searchParams);
const pathOf = (address: string) => new URL(address, "https://x.test").pathname;
const press = (page: unknown, button: string, fields: Query = {}) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return redirectOf(actionOf(page, { button })(form));
};

/* ----- what waits ----------------------------------------------------------------- */

test("Vandaag and Planning count the same people who wait, and a request in the portal stays until it is decided", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const longAgo = new Date(Date.now() - 60 * 864e5);
  await db.insert(chefSubmissions).values({ externalId: "c-1", rawPayload: {} });
  await db.insert(clientSubmissions).values([
    { externalId: "k-1", rawPayload: {} },
    { externalId: "k-2", rawPayload: {}, status: "triaged" },
    { externalId: "p-1", rawPayload: {}, source: "client_portal", clientId: client.id },
    { externalId: "p-2", rawPayload: {}, source: "client_portal", clientId: client.id, status: "triaged", createdAt: longAgo },
    { externalId: "p-3", rawPayload: {}, source: "client_portal", clientId: client.id, status: "converted" },
  ]);
  assert.match(words(await show(await DashboardPage(search()))), /1 chef · 1 nieuwe klant · 2 van bestaande klanten/);
  assert.match(words(await show(await PlanningPage(search()))), /1 chef · 3 klant/);
});

test("who plans and may not open clients sees how many wait, without a name", async () => {
  await signIn({ role: "planner" });
  const client = await makeClient();
  await db.insert(clientSubmissions).values([
    { externalId: "k-1", rawPayload: {}, companyName: "Restaurant Wilg" },
    { externalId: "p-1", rawPayload: {}, source: "client_portal", clientId: client.id, companyName: client.companyName, status: "triaged" },
  ]);
  const text = words(await show(await PlanningPage(search())));
  assert.match(text, /0 chef · 2 klant/);
  assert.ok(!text.includes(client.companyName) && !text.includes("Restaurant Wilg"));
});

/* ----- a chef who cannot come ------------------------------------------------------- */

test("who is refused because the chef is away reads that a day off can be the reason", async () => {
  const owner = await signIn({ role: "owner" });
  const { chef, shift, placement } = await makeJob({ placement: { status: "accepted" } });
  const day = amsterdamDayKey(shift.startsAt);
  // The page was open before the chef said so. A page opened after it has no button to press.
  const open = await PlanningPage(search());
  await setChefDays({ chefId: chef.id, from: day, to: day, state: "blocked", source: "chef", actorUserId: owner.id });
  const later = await PlanningPage(search());
  assert.throws(() => actionOf(later, { button: "Bevestig" }));
  assert.match(words(await show(later)), /Bevestigen kan alleen met reden heeft [^:]* geblokkeerd/);

  const planned = await press(open, "Bevestig", { placementId: placement.id });
  assert.equal(pathOf(planned), "/admin/planning");
  assert.match(words(await show(await PlanningPage(search(queryOf(planned))))), /Deze kok kan nu niet: [^.]*niet beschikbaar op die dag/);

  assert.match(
    words(await show(await ShiftPage(at(shift.id, { err: "geblokkeerd" })))),
    /Er staat iets in de weg: [^.]*een dag waarop de chef niet beschikbaar is/,
  );
  assert.equal(mails.length, 0);
});

/* ----- file storage that is off ------------------------------------------------------ */

test("a client who cannot upload reads the same Dutch sentence as a chef", async () => {
  const [chef, client, user] = [await makeChef(), await makeClient(), await makeUser()];
  const file = { filename: "rie.pdf", mimeType: "application/pdf", sizeBytes: 1000, uploadedBy: user.id };
  const forChef = await requestChefDocumentUpload({ ...file, chefId: chef.id, type: "other" });
  const forClient = await requestClientDocumentUpload({ ...file, clientId: client.id, type: "rie_document" });
  assert.deepEqual(forClient, { ok: false, error: "Documenten opslaan kan nu niet. Laat het de beheerder weten." });
  assert.deepEqual(forClient, forChef);
});

/* ----- activating a login ------------------------------------------------------------- */

test("activating somebody says whether the welcome mail went out, and whether the login was active already", async () => {
  await signIn({ role: "super_admin" });
  const activate = async (kind: "chef" | "internal", status: "invited" | "disabled") => {
    const target = await makeUser({ kind, status });
    const page = await UserPage(at(target.id));
    const read = async () => words(await show(await UserPage(at(target.id, queryOf(await press(page, "Activeer account", { targetUserId: target.id }))))));
    return { first: await read(), second: await read() };
  };

  const sent = await activate("chef", "invited");
  assert.match(sent.first, /Het account is actief en de welkomstmail is verstuurd/);
  assert.match(sent.second, /Dit account was al actief\. Er is geen nieuwe mail verstuurd/);
  assert.equal(mails.length, 1);

  mailService.refuse = "daily limit";
  assert.match((await activate("chef", "invited")).first, /De welkomstmail is niet verstuurd/);
  // A colleague gets no welcome mail here, so none has failed.
  const colleague = (await activate("internal", "disabled")).first;
  assert.match(colleague, /Het account is actief: inloggen kan\. Een collega krijgt hierover geen mail/);
  assert.doesNotMatch(colleague, /De welkomstmail is niet verstuurd/);
});

test("activating an account that is gone by now says so on the list, because its own page is gone too", async () => {
  await signIn({ role: "super_admin" });
  const target = await makeUser({ kind: "chef", status: "invited" });
  const page = await UserPage(at(target.id));
  await db.delete(users).where(eq(users.id, target.id));
  const seen = await landOn(await press(page, "Activeer account", { targetUserId: target.id }));
  assert.equal(seen.path, USERS);
  assert.match(seen.text, /Activeren is niet gelukt: er is geen account meer/);
});

/* ----- looking along as somebody else ------------------------------------------------- */

const APP = "https://app.test.invalid";
/** Press "Bekijk als", and give the address the browser goes to. */
async function lookAs(userId: string, origin: string | null = APP) {
  const request = new NextRequest(`${APP}/api/impersonate/${userId}`, { method: "POST", headers: origin ? { origin } : {} });
  const response = await viewAs(request, { params: Promise.resolve({ userId }) });
  assert.equal(response.status, 303, "the browser goes to a page");
  const to = new URL(response.headers.get("location")!);
  assert.equal(to.origin, APP);
  return to.pathname + to.search;
}
const inLog = (action: "impersonation.start" | "impersonation.stop") => db.$count(auditLog, eq(auditLog.action, action));
/** The page of the users, or of one of them, that the browser lands on. */
async function landOn(address: string) {
  const path = pathOf(address);
  const page = path === USERS ? UsersPage(search(queryOf(address))) : UserPage(at(path.split("/").pop()!, queryOf(address)));
  return { path, text: words(await show(await page)) };
}
afterEach(() => cookieJar.clear());

test("looking along as a chef opens the portal of that chef and is written down", async () => {
  await signIn({ role: "super_admin" });
  const chef = await makeUser({ kind: "chef", status: "active" });
  assert.equal(await lookAs(chef.id), "/chef");
  assert.ok(cookieJar.size > 0);
  assert.equal(await inLog("impersonation.start"), 1);
});

test("looking along that does not start says why, on a page of the office", async () => {
  const me = await signIn({ role: "super_admin" });
  const chef = await makeUser({ kind: "chef", status: "active" });
  const invited = await makeUser({ kind: "chef", status: "invited" });

  for (const [address, path, sentence] of [
    [await lookAs(invited.id), `${USERS}/${invited.id}`, /Meekijken is niet gestart: dit account is niet actief/],
    [await lookAs(me.id), `${USERS}/${me.id}`, /Meekijken is niet gestart: als jezelf of als een andere beheerder kan het niet/],
    [await lookAs(NOBODY), USERS, /Meekijken is niet gestart: deze gebruiker bestaat niet \(meer\)/],
    [await lookAs(chef.id, "https://elders.invalid"), USERS, /Meekijken is niet gestart: de vraag kwam niet van deze pagina/],
    [await lookAs(chef.id, "null"), USERS, /Meekijken is niet gestart: de vraag kwam niet van deze pagina/],
  ] as const) {
    const seen = await landOn(address);
    assert.equal(seen.path, path);
    assert.match(seen.text, sentence);
  }
  assert.equal(cookieJar.size, 0, "nothing has started");
  assert.equal(await inLog("impersonation.start"), 0);
});

test("looking along as a second person that does not start: the first one ends, so the reason can be read", async () => {
  await signIn({ role: "super_admin" });
  const chef = await makeUser({ kind: "chef", status: "active" });
  const invited = await makeUser({ kind: "chef", status: "invited" });
  for (const [who, sentence] of [
    [invited.id, /Meekijken is niet gestart: dit account is niet actief/],
    [NOBODY, /Meekijken is niet gestart: deze gebruiker bestaat niet \(meer\)/],
  ] as const) {
    await lookAs(chef.id);
    assert.match((await landOn(await lookAs(who))).text, sentence);
    assert.equal(cookieJar.size, 0);
  }
  assert.equal(await inLog("impersonation.stop"), 2);

  // A request from another site ends nothing.
  await lookAs(chef.id);
  await lookAs(invited.id, "https://elders.invalid");
  assert.ok(cookieJar.size > 0);
  assert.equal(await inLog("impersonation.stop"), 2);
});

test("only the administrator can look along; anybody else goes to his own first page", async () => {
  const chef = await makeUser({ kind: "chef", status: "active" });
  await signIn({ role: "owner" });
  assert.equal(await lookAs(chef.id), "/admin/business");
  login.session = null;
  assert.equal(await lookAs(chef.id), "/login?next=%2Fadmin%2Fsystem%2Fusers");
  assert.equal(cookieJar.size, 0);
  assert.equal(await inLog("impersonation.start"), 0);
});

/* ----- the page with the mails ---------------------------------------------------------- */

test("the page with the mails says when each goes out, and that there are more", async () => {
  await signIn({ role: "super_admin" });
  const html = await show(await EmailsPage());
  const text = words(html);
  assert.doesNotMatch(text, /Alle emails/);
  assert.match(text, /Het systeem verstuurt er meer/);
  assert.match(text, /Verstuurd naar de klant zodra kantoor de plaatsing bevestigt/);
  assert.match(text, /Shift bevestigd, voor de klant \(voorstel\)[^→]*→ [^.]*Nog niet verstuurd/);
  // Every mail on the page can be opened.
  const mailsOnPage = [...html.matchAll(/<iframe src="\/api\/admin\/emails\/([^"]+)"/g)].map((m) => m[1]!);
  assert.equal(new Set(mailsOnPage).size, mailsOnPage.length, "each of them once");
  for (const mail of ["document-refused", "hours-corrected"]) assert.ok(mailsOnPage.includes(mail), mail);
  for (const template of mailsOnPage) {
    const response = await previewMail(new NextRequest(`${APP}/api/admin/emails/${template}`), { params: Promise.resolve({ template }) });
    assert.equal(response.status, 200, template);
  }
});

/* ----- the checklist of an appointment ---------------------------------------------------- */

test("a double click on a checklist item leaves it ticked, and two items ticked at once both stay", async () => {
  await signIn({ role: "owner" });
  const [event] = await db
    .insert(agendaEvents)
    .values({
      type: "intake_call",
      title: "Kennismaking",
      startsAt: new Date(),
      checklist: ["Uniform", "Papieren", "Tarief"].map((label) => ({ label, done: false })),
    })
    .returning();
  /** The form behind one box, as it stands on the page now. */
  const box = async (label: string) => {
    const html = await show(await AgendaPage(search()));
    const form = html.match(/<form[\s\S]*?<\/form>/g)!.find((f) => f.includes(`aria-label="${label}"`))!;
    const data = new FormData();
    for (const [, name, value] of form.matchAll(/name="([^"]+)" value="([^"]*)"/g)) data.set(name!, value!);
    return data;
  };
  const ticked = async () =>
    (await db.select().from(agendaEvents).where(eq(agendaEvents.id, event!.id)))[0]!.checklist!.filter((i) => i.done).map((i) => i.label);

  const uniform = await box("Uniform");
  await setChecklistItemAction(uniform);
  await setChecklistItemAction(uniform);
  assert.deepEqual(await ticked(), ["Uniform"]);

  await Promise.all([await box("Papieren"), await box("Tarief")].map((form) => setChecklistItemAction(form)));
  assert.deepEqual(await ticked(), ["Uniform", "Papieren", "Tarief"]);

  await setChecklistItemAction(await box("Uniform"));
  assert.deepEqual(await ticked(), ["Papieren", "Tarief"], "a next press on a ticked box unticks it");

  const gone = await box("Papieren");
  gone.set("index", "9");
  assert.match(await redirectOf(setChecklistItemAction(gone)), /agenda-ongewijzigd/);
  assert.equal((await ticked()).length, 2);
});
