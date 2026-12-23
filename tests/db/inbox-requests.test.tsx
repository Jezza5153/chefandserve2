/** The inbox: requests of clients we have, who an application could be, and what a button did. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { and, eq } from "drizzle-orm";

import InboxDetailPage from "@/app/(admin)/admin/business/inbox/[kind]/[id]/page";
import InboxPage from "@/app/(admin)/admin/business/inbox/page";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefs,
  chefSubmissions,
  clients,
  clientShiftChangeRequests,
  clientSubmissions,
  notifications,
  permissions,
  users,
} from "@/lib/db/schema";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

function at(t: TestContext, day: string) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime(day, "12:00")! });
}

let n = 0;
async function request(v: Partial<typeof clientSubmissions.$inferInsert> = {}) {
  const [row] = await db.insert(clientSubmissions).values({ externalId: `k-${++n}`, rawPayload: {}, ...v }).returning();
  return row!;
}
async function application(v: Partial<typeof chefSubmissions.$inferInsert> = {}) {
  const [row] = await db.insert(chefSubmissions).values({ externalId: `c-${++n}`, rawPayload: {}, ...v }).returning();
  return row!;
}
const fromPortal = (client: { id: string; companyName: string }, v: Partial<typeof clientSubmissions.$inferInsert> = {}) =>
  request({ source: "client_portal", status: "triaged", clientId: client.id, companyName: client.companyName, ...v });

const inbox = async (query: Record<string, string> = {}) => words(await show(await InboxPage({ searchParams: Promise.resolve(query) })));
const detail = (kind: "chef" | "client", id: string, query: Record<string, string> = {}) =>
  InboxDetailPage({ params: Promise.resolve({ kind, id }), searchParams: Promise.resolve(query) });
const read = async (...args: Parameters<typeof detail>) => words(await show(await detail(...args)));
/** Press a button on the page of one request, and give the address it goes to. */
async function press(kind: "chef" | "client", id: string, prop: string, fields: [string, string][] = []) {
  const data = new FormData();
  for (const [name, value] of fields) data.append(name, value);
  return redirectOf(actionOf(await detail(kind, id), { prop })(data));
}
const query = (url: string) => Object.fromEntries(new URL(url, "http://test.invalid").searchParams);
const readRequest = async (id: string) => (await db.select().from(clientSubmissions).where(eq(clientSubmissions.id, id)))[0]!;

/* ----- the list ----------------------------------------------------------- */

test("what clients ask in the portal stands on the first screen, the first day first", async (t) => {
  at(t, "2027-03-01");
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  await fromPortal(client, { status: "new", dateNeeded: "2027-04-10", roleRequested: "sous_chef", headcount: 2, segment: "fine_dining" });
  await fromPortal(client, { dateNeeded: "2027-02-10", roleRequested: "commis" });
  await fromPortal(client, { dateNeeded: "2027-02-28 t/m 2027-03-02", roleRequested: "bediening", headcount: 1 });
  await fromPortal(client, { dateNeeded: "2027-03-05", status: "converted", roleRequested: "patissier" });
  await request({ companyName: "Restaurant Wilg", roleRequested: "chef" });

  const text = await inbox();
  assert.match(text, /Aanvragen van klanten \(3\)/);
  assert.equal(text.match(/Hotel Noord/g)!.length, 3, "each of them once on the page");
  const order = ["28 feb 2027 t/m", "10 apr 2027", "10 feb 2027"].map((day) => text.indexOf(day));
  assert.ok(order.every((place) => place > 0), text);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(text, /Hotel Noord za 10 apr 2027 · Sous-chef · 2 personen · Fine dining/);
  assert.match(text, /10 feb 2027 · Commis[^·]*datum is voorbij/);
  assert.equal(text.match(/datum is voorbij/g)!.length, 1);
  assert.match(text, /Restaurant Wilg .*Chef \/ kok/);
  assert.doesNotMatch(text, /sous_chef|fine_dining/);

  assert.doesNotMatch(await inbox({ kind: "chef" }), /Aanvragen van klanten/);
  // On the other lists they stand between the rest.
  const waiting = await inbox({ status: "triaged" });
  assert.doesNotMatch(waiting, /Aanvragen van klanten \(/);
  assert.equal(waiting.match(/Hotel Noord/g)!.length, 2);
});

test("a long list of requests is folded, none is left out", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  for (let day = 10; day < 23; day++) await fromPortal(client, { dateNeeded: `2099-01-${day}`, headcount: day });
  const text = await inbox();
  assert.match(text, /Aanvragen van klanten \(13\)/);
  assert.match(text, /19 jan 2099 .*Nog 3 aanvragen .*20 jan 2099/);
  for (let day = 10; day < 23; day++) assert.match(text, new RegExp(`${day} personen`));
});

test("the requests of one client include the ones that were linked to it", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  await request({ companyName: "Noord BV", status: "converted", convertedToClientId: client.id });
  await request({ companyName: "Restaurant Wilg" });
  const text = await inbox({ clientId: client.id });
  assert.match(text, /Noord BV/);
  assert.doesNotMatch(text, /Restaurant Wilg/);
});

test("a request to cancel says what the client was shown", async () => {
  await signIn({ role: "owner" });
  const ask = async (shownCostPercent: number | null, shownCostCents: number | null) => {
    await db.delete(clientShiftChangeRequests);
    const { client, shift } = await makeJob();
    await db.insert(clientShiftChangeRequests).values({
      shiftId: shift.id, clientId: client.id, kind: "cancel", reason: "Feest gaat niet door", shownCostPercent, shownCostCents,
    });
    return inbox();
  };
  const half = await ask(50, 18000);
  assert.match(half, /Kosten getoond aan de klant: 50%, € 180,00 excl\. btw/);
  assert.match(half, /Sous-chef ·/);
  assert.match(await ask(100, null), /getoond aan de klant: 100%, zonder bedrag/);
  assert.match(await ask(0, 0), /getoond aan de klant: kosteloos/);
  assert.doesNotMatch(await ask(null, null), /getoond aan de klant/);
});

/* ----- one request -------------------------------------------------------- */

test("a request of a client we have shows that client and can not become a second one", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  const row = await fromPortal(client, { roleRequested: "sous_chef", segment: "fine_dining" });
  const page = await detail("client", row.id);
  const html = await show(page);
  const text = words(html);
  assert.match(text, /via het klantportaal/);
  assert.match(text, /Aangevraagd door klant Hotel Noord/);
  assert.match(text, /Rol gevraagd Sous-chef Segment Fine dining/);
  assert.ok(html.includes(`/admin/business/shifts/new?clientId=${client.id}`));
  assert.doesNotMatch(text, /Toevoegen als klant|als nieuwe klant|Dit is dezelfde/);
  assert.throws(() => actionOf(page, { prop: "convert" }));

  // Also from a page that was opened before the client was known.
  const later = await request({ companyName: "Restaurant Wilg" });
  const add = actionOf(await detail("client", later.id), { prop: "convert" });
  await db.update(clientSubmissions).set({ clientId: client.id }).where(eq(clientSubmissions.id, later.id));
  const to = await redirectOf(add(new FormData()));
  assert.match(await read("client", later.id, query(to)), /Een tweede klant is niet nodig/);
  assert.equal((await db.select().from(clients)).length, 1);
});

test("a shift for a request goes to the client who asked, also when a second profile was made of it", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  const second = await makeClient({ companyName: "Noord BV" });
  const row = await fromPortal(client, { status: "converted", convertedToClientId: second.id });
  const html = await show(await detail("client", row.id));
  assert.match(words(html), /Aangevraagd door klant Hotel Noord/);
  assert.ok(html.includes(`/admin/business/shifts/new?clientId=${client.id}`));
  assert.ok(!html.includes(second.id));
});

test("somebody new is added with one press, and the page of the chef opens", async () => {
  await signIn({ role: "owner" });
  const origin = { landing: "/werken-als-chef", referrer: "google.nl" };
  const row = await application({ source: "native_apply", fullName: "Sanne Voorbeeld", email: "s@test.invalid", origin });
  const text = await read("chef", row.id);
  assert.match(text, /Kwam binnen via pagina Werken als chef, vanaf google\.nl/);
  assert.match(text, /via het sollicitatieformulier/);
  assert.match(text, /Toevoegen als chef/);
  const to = await press("chef", row.id, "convert");
  const [chef] = await db.select().from(chefs);
  assert.equal(to, `/admin/business/chefs/${chef!.id}`);

  const after = await detail("chef", row.id);
  assert.throws(() => actionOf(after, { prop: "convert" }), "nothing is left to press");
  assert.match(await read("chef", row.id), /Hoort bij chef Sanne Voorbeeld/);
  await db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, chef!.id));
  const removed = await show(await detail("chef", row.id));
  assert.match(words(removed), /Hoort bij chef Sanne Voorbeeld \(verwijderd\)/);
  assert.ok(!removed.includes(`/admin/business/chefs/${chef!.id}`));
});

test("a likely double is shown with what differs, and a person picks", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ fullName: "Sanne Voorbeeld", email: "s@test.invalid", phone: "06-11112222" });
  const row = await application({ fullName: "Sanne Voorbeeld", email: "S@test.invalid", phone: "06-33334444" });
  const html = await show(await detail("chef", row.id));
  const text = words(html);
  assert.match(text, /Staat deze chef er al\?/);
  assert.match(text, /Sanne Voorbeeld · zelfde e-mailadres, de naam lijkt erop/);
  assert.match(text, /Telefoon: hier 06-33334444 , in het profiel 06-11112222/);
  assert.ok(html.includes(`/admin/business/chefs/${chef.id}`));
  assert.match(html, new RegExp(`name="seen"[^>]*value="${chef.id}"`));
  assert.doesNotMatch(text, /Toevoegen als chef/);

  // A press that did not show the double adds nobody.
  const refused = await press("chef", row.id, "convert");
  assert.match(await read("chef", row.id, query(refused)), /Er is niets toegevoegd/);
  assert.equal((await db.select().from(chefs)).length, 1);

  const linked = await press("chef", row.id, "convert", [["linkTo", chef.id]]);
  const after = await read("chef", row.id, query(linked));
  assert.match(after, /Gekoppeld\. In het profiel is niets veranderd/);
  assert.match(after, /Hoort bij chef Sanne Voorbeeld/);
  assert.equal((await db.select().from(chefs)).length, 1);
});

test("an address that is somebody's login is said before adding", async () => {
  await signIn({ role: "owner" });
  const user = await makeUser({ kind: "client", email: "zaak@test.invalid" });
  const row = await application({ fullName: "Sanne Voorbeeld", email: "zaak@test.invalid" });
  const text = await read("chef", row.id);
  assert.match(text, /Let op .*Er is iets met dit e-mailadres/);
  assert.match(text, /al de login van een klant/);
  assert.doesNotMatch(text, /Staat deze chef er al|Dit is dezelfde/);
  await press("chef", row.id, "convert", [["seen", user.id]]);
  assert.equal((await db.select().from(chefs)).length, 1);
});

test("who may not see chefs reads no name and leaves a likely double to somebody else", async () => {
  await signIn({ role: "reader", grants: ["inbox.triage"] });
  const chef = await makeChef({ fullName: "S. Geheim", email: "s@test.invalid", phone: "06-11112222" });
  const row = await application({ fullName: "Sanne Voorbeeld", email: "s@test.invalid", phone: "06-33334444" });
  const html = await show(await detail("chef", row.id));
  assert.match(words(html), /Onbekend voor jou · zelfde e-mailadres/);
  assert.match(words(html), /jij mag geen chefs bekijken\. Vraag iemand die dat wel mag/);
  assert.doesNotMatch(html, /Geheim|06-11112222|Toch als nieuwe|Dit is dezelfde/);
  assert.ok(!html.includes(chef.id));
  // Also when the answer is sent without the button.
  const convert = actionOf(await detail("chef", (await application({ fullName: "Bo Li" })).id), { prop: "convert" });
  assert.match(await redirectOf(convert(new FormData())), /ok=added-chef/);
  for (const answer of ["seen", "linkTo"]) await press("chef", row.id, "convert", [[answer, chef.id]]);
  assert.equal((await db.select().from(chefSubmissions).where(eq(chefSubmissions.id, row.id)))[0]!.status, "new");
  assert.equal((await db.select().from(chefs)).length, 2);
});

test("after a request is picked up the page says whether the client was told", async () => {
  await signIn({ role: "owner" });
  const pickUp = async (login: Partial<typeof users.$inferInsert> | null) => {
    const user = login && (await makeUser({ kind: "client", status: "active", ...login }));
    const asked = await fromPortal(await makeClient({ userId: user?.id }));
    const to = await redirectOf(actionOf(await detail("client", asked.id), { button: "Markeer opgepakt" })(new FormData()));
    assert.equal((await readRequest(asked.id)).status, "converted");
    const told = user ? await db.$count(notifications, eq(notifications.userId, user.id)) : 0;
    return { told, text: await read("client", asked.id, query(to)) };
  };
  const TOLD = /opgepakt\. De klant heeft een melding in het portaal gekregen/;
  const UNTOLD = /opgepakt\. De klant heeft geen bericht gekregen: bel of mail zelf/;

  const withLogin = await pickUp({});
  assert.match(withLogin.text, TOLD);
  assert.equal(withLogin.told, 1);
  assert.match((await pickUp(null)).text, UNTOLD);
  assert.match((await pickUp({ status: "disabled" })).text, UNTOLD, "who cannot log in does not read it");
});

test("who may not decide about the inbox adds, links and refuses nobody", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ email: "s@test.invalid" });
  const double = await application({ fullName: "Sanne Voorbeeld", email: "s@test.invalid" });
  const fresh = await request({ companyName: "Restaurant Wilg" });
  const buttons: [(data: FormData) => Promise<unknown>, [string, string][]][] = [
    [actionOf(await detail("chef", double.id), { prop: "convert" }), [["linkTo", chef.id]]],
    [actionOf(await detail("client", fresh.id), { prop: "convert" }), []],
    [actionOf(await detail("client", fresh.id), { button: "Afwijzen" }), []],
    [actionOf(await detail("client", fresh.id), { button: "Dubbel" }), []],
    [actionOf(await detail("client", fresh.id), { button: "Markeer opgepakt" }), []],
  ];
  // The page is still open when the right is gone.
  await db.delete(permissions).where(and(eq(permissions.resource, "inbox"), eq(permissions.action, "triage")));
  for (const [action, fields] of buttons) {
    const data = new FormData();
    for (const [name, value] of fields) data.append(name, value);
    assert.doesNotMatch(await redirectOf(action(data)), /inbox/);
  }
  assert.equal((await readRequest(fresh.id)).status, "new");
  assert.equal((await db.select().from(chefSubmissions))[0]!.status, "new");
  assert.equal((await db.select().from(chefs)).length + (await db.select().from(clients)).length, 1);
});

test("two people with one address can both be added after a look", async () => {
  await signIn({ role: "owner" });
  const first = await makeClient({ companyName: "Hotel Noord", email: "info@test.invalid" });
  const row = await request({ companyName: "Restaurant Wilg", email: "info@test.invalid" });
  const to = await press("client", row.id, "convert", [["seen", first.id]]);
  const added = (await db.select().from(clients)).find((client) => client.id !== first.id)!;
  assert.equal(to, `/admin/business/clients/${added.id}`);
});

test("who plans adds a client and stays in the inbox, and nobody gets a message", async () => {
  await signIn({ role: "planner" });
  const before = (await db.select().from(users)).length;
  const row = await request({ companyName: "Restaurant Wilg", email: "wilg@test.invalid" });
  const to = await press("client", row.id, "convert");
  assert.ok(to.startsWith(`/admin/business/inbox/client/${row.id}?`), to);
  const html = await show(await detail("client", row.id, query(to)));
  const [client] = await db.select().from(clients);
  assert.match(words(html), /Klant toegevoegd\. Er is geen bericht verstuurd en inloggen kan nog niet/);
  assert.match(words(html), /Hoort bij klant Restaurant Wilg/);
  assert.ok(!html.includes(`/admin/business/clients/${client!.id}`), "no link to a page that sends him away");
  assert.ok(html.includes(`/admin/business/shifts/new?clientId=${client!.id}`));
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(notifications)).length, 0);
  assert.equal((await db.select().from(users)).length, before);
});

test("a button on a page that is behind changes nothing and says so", async () => {
  await signIn({ role: "owner" });
  const row = await request({ companyName: "Restaurant Wilg" });
  const page = await detail("client", row.id);
  const reject = actionOf(page, { button: "Afwijzen" });
  const start = actionOf(page, { button: "Markeer in behandeling" });
  const add = actionOf(page, { prop: "convert" });
  const client = await makeClient();
  await db
    .update(clientSubmissions)
    .set({ status: "converted", convertedToClientId: client.id })
    .where(eq(clientSubmissions.id, row.id));
  for (const action of [reject, start]) {
    const to = await redirectOf(action(new FormData()));
    assert.match(await read("client", row.id, query(to)), /intussen door iemand anders verwerkt/);
  }
  assert.match(await read("client", row.id, query(await redirectOf(add(new FormData())))), /al verwerkt\. Er is niets veranderd/);
  assert.equal((await readRequest(row.id)).status, "converted");
  assert.equal((await db.select().from(clients)).length, 1);

  await db.update(clientSubmissions).set({ status: "cancelled_by_client", convertedToClientId: null }).where(eq(clientSubmissions.id, row.id));
  assert.match(await read("client", row.id, query(await redirectOf(add(new FormData())))), /intussen door iemand anders verwerkt/);
  const gone = await read("client", row.id);
  assert.match(gone, /Ingetrokken door klant/);
  assert.doesNotMatch(gone, /Afwijzen|Toevoegen als|Markeer opgepakt/);
});

test("an open request can still be picked up and refused", async () => {
  await signIn({ role: "owner" });
  const row = await request({ companyName: "Restaurant Wilg" });
  await redirectOf(actionOf(await detail("client", row.id), { button: "Markeer in behandeling" })(new FormData()));
  assert.equal((await readRequest(row.id)).status, "triaged");
  const data = new FormData();
  data.set("reason", "Te ver weg");
  await redirectOf(actionOf(await detail("client", row.id), { button: "Afwijzen" })(data));
  const after = await readRequest(row.id);
  assert.deepEqual([after.status, after.rejectedReason], ["rejected", "Te ver weg"]);
});

/* ----- a double ------------------------------------------------------------- */

test("a request that was sent twice is set to double: it leaves the list, stands under its own filter, and nobody gets a message", async () => {
  const user = await signIn({ role: "owner" });
  const login = await makeUser({ kind: "client", status: "active" });
  const row = await fromPortal(await makeClient({ companyName: "Hotel Noord", userId: login.id }));
  const open = await detail("client", row.id);
  assert.match(words(await show(open)), /De klant leest in het portaal: &quot;We hebben deze aanvraag samengevoegd met een bestaande\.&quot;/);
  const double = actionOf(open, { button: "Dubbel" });
  const to = await redirectOf(double(new FormData()));

  const after = await read("client", row.id, query(to));
  assert.match(after, /Op dubbel gezet\. Er is geen bericht verstuurd\./);
  assert.match(after, /afgehandeld op/);
  assert.doesNotMatch(after, /in behandeling sinds/);
  assert.doesNotMatch(after, /Staat deze aanvraag er al een keer|Afwijzen/);
  const now = await readRequest(row.id);
  assert.deepEqual([now.status, now.triagedBy, now.rejectedReason], ["duplicate", user.id, null]);
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "intake.duplicate"));
  assert.deepEqual([log!.userId, log!.resource, log!.resourceId], [user.id, "client_submission", row.id]);
  assert.deepEqual([mails.length, await db.$count(notifications)], [0, 0]);

  const links = await show(await InboxPage({ searchParams: Promise.resolve({ status: "all" }) }));
  assert.match(links, /href="[^"]*status=duplicate"[^>]*>Dubbel</);
  assert.match(await inbox({ status: "duplicate" }), /Hotel Noord/);
  for (const status of ["new", "triaged"]) assert.doesNotMatch(await inbox({ status }), /Hotel Noord/);
});

test("an application that a colleague finished in the meantime is not set to double", async () => {
  await signIn({ role: "owner" });
  const row = await application({ fullName: "Sanne Voorbeeld", rejectedReason: "stond er al" });
  const open = await detail("chef", row.id);
  assert.match(words(await show(open)), /Staat deze aanmelding er al een keer\? .*verwerk alleen de andere\./);
  assert.doesNotMatch(words(await show(open)), /leest in het portaal/);
  const press = () => redirectOf(actionOf(open, { button: "Dubbel" })(new FormData()));
  await db.update(chefSubmissions).set({ status: "converted" });
  assert.match(await press(), /err=stale/);
  assert.equal((await db.select().from(chefSubmissions))[0]!.status, "converted");

  await db.update(chefSubmissions).set({ status: "new" });
  assert.match(await press(), /ok=duplicate/);
  const [now] = await db.select().from(chefSubmissions);
  assert.deepEqual([now!.status, now!.rejectedReason], ["duplicate", "stond er al"]);
});
