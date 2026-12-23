/** Adding a chef or client by hand: from the lists and from a new shift, never twice without a question. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import NewChefPage from "@/app/(admin)/admin/business/chefs/new/page";
import ChefsPage from "@/app/(admin)/admin/business/chefs/page";
import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import NewClientPage from "@/app/(admin)/admin/business/clients/new/page";
import ClientsPage from "@/app/(admin)/admin/business/clients/page";
import type { AddAnswer } from "@/app/(admin)/admin/business/AddPersonForm";
import NewShiftPage from "@/app/(admin)/admin/business/shifts/new/page";
import { db } from "@/lib/db/client";
import { chefs, clientContacts, clients, clientSubmissions, emailMessages, notifications, users } from "@/lib/db/schema";
import { convertClientSubmission } from "@/lib/domain/conversions";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";
import { form } from "./_hours";

useDatabase();

type Query = Record<string, string>;
const search = (query: Query = {}) => ({ searchParams: Promise.resolve(query) }) as never;
const at = (id: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });

/** Send the form of a new chef or client: what it answers, or where it goes after adding. */
async function add(page: unknown, fields: Record<string, string | string[]>) {
  const action = actionOf(page, { prop: "action" }) as unknown as (was: null, data: FormData) => Promise<AddAnswer>;
  let answer: AddAnswer = null;
  const to = await redirectOf(action(null, form(fields)).then((a) => void (answer = a))).catch((e) => {
    if (!answer) throw e;
    return null;
  });
  return { to, answer: answer as AddAnswer };
}
/** The same for a form that answers with only a sentence. */
const save = (page: unknown, fields: Record<string, string>) => {
  const action = actionOf(page, { prop: "updateBasics" }) as unknown as (was: null, data: FormData) => Promise<string>;
  return action(null, form(fields)).catch((e) => redirectOf(Promise.reject(e)));
};

/* ----- adding ------------------------------------------------------------- */

test("a chef is added with what was typed, and nobody is told or invited", async () => {
  const user = await signIn({ role: "owner" });
  const { to } = await add(await NewChefPage(), {
    fullName: " Sam Voorbeeld ",
    email: "Sam@Test.invalid",
    phone: "06 12345678",
    city: "Teststad",
    vakniveau: "sous_chef",
    segments: ["hotel", "event", "made-up"],
    hourlyRateMinEur: "25,50",
    hourlyRateMaxEur: "32",
    how: "telefoon",
  });
  const [chef, ...more] = await db.select().from(chefs);
  assert.equal(more.length, 0);
  assert.equal(to, `/admin/business/chefs/${chef!.id}?ok=saved`);
  const { fullName, email, phone, city, vakniveau, segments, hourlyRateMinCents, hourlyRateMaxCents, origin, status, userId, createdBy } = chef!;
  assert.deepEqual(
    { fullName, email, phone, city, vakniveau, segments, hourlyRateMinCents, hourlyRateMaxCents, origin, status, userId, createdBy },
    {
      fullName: "Sam Voorbeeld",
      email: "sam@test.invalid",
      phone: "06 12345678",
      city: "Teststad",
      vakniveau: "sous_chef",
      segments: ["hotel", "event"],
      hourlyRateMinCents: 2550,
      hourlyRateMaxCents: 3200,
      origin: { how: "telefoon" },
      status: "onboarding",
      userId: null,
      createdBy: user.id,
    },
  );
  assert.equal(mails.length, 0);
  assert.deepEqual([await db.select().from(emailMessages), await db.select().from(notifications)], [[], []]);
  assert.equal((await db.select().from(users)).length, 1, "no login");
});

test("a client added from a new shift comes back there and is chosen, without a mail, bell or login", async () => {
  await signIn({ role: "owner" });
  const start = await show(await NewShiftPage(search()), "/admin/business/shifts/new");
  assert.match(start, /href="\/admin\/business\/clients\/new\?terug=dienst"/);

  const { to } = await add(await NewClientPage(search({ terug: "dienst" })), {
    companyName: "Hotel Linde", contactName: "Eva Test", email: "info@test.invalid", phone: "", address: "Kade 2", city: "Teststad", how: "",
  });
  const [client] = await db.select().from(clients);
  assert.equal(to, `/admin/business/shifts/new?clientId=${client!.id}`);
  assert.deepEqual([client!.status, client!.address, client!.origin, client!.userId], ["prospect", "Kade 2", null, null]);

  const back = await show(await NewShiftPage(search({ clientId: client!.id })), "/admin/business/shifts/new");
  assert.match(back, new RegExp(`<option value="${client!.id}" selected="">Hotel Linde</option>`));
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(notifications)).length, 0);
  assert.equal((await db.select().from(users)).length, 1);
});

test("the way back is one known place, whatever stands in the address", async () => {
  await signIn({ role: "owner" });
  for (const [companyName, terug] of [
    ["Hotel Linde", "https://other.test.invalid"],
    ["Zaal Wilg", "//other.test.invalid"],
    ["Brasserie Beuk", "/admin/system/users"],
  ] as const) {
    const { to } = await add(await NewClientPage(search({ terug })), { companyName });
    assert.match(to!, /^\/admin\/business\/clients\/[0-9a-f-]+\?ok=saved$/);
  }
});

test("a mistake is named and adds nobody", async () => {
  await signIn({ role: "owner" });
  const chef = async (fields: Query) => (await add(await NewChefPage(), fields)).answer!.error;
  assert.match(await chef({ fullName: "", phone: "0612345678" }), /^Naam: vul dit veld in\.$/);
  assert.match(await chef({ fullName: "Sam" }), /e-mailadres of een telefoonnummer/);
  assert.match(await chef({ fullName: "Sam", email: "sam@" }), /^E-mail: dit is geen e-mailadres/);
  assert.match(await chef({ fullName: "Sam", phone: "0612345678", hourlyRateMinEur: "veel" }), /^Tarief van: dit is geen bedrag/);
  assert.match(await chef({ fullName: "Sam", phone: "0612345678", hourlyRateMinEur: "40", hourlyRateMaxEur: "30" }), /hoger dan het hoogste/);
  const client = await add(await NewClientPage(search()), { companyName: " " });
  assert.match(client.answer!.error, /^Bedrijfsnaam: vul dit veld in\.$/);
  assert.deepEqual([await db.select().from(chefs), await db.select().from(clients)], [[], []]);
});

/* ----- never twice without a question ------------------------------------- */

test("somebody we may know already is a question: only a tick for exactly these ones adds", async () => {
  await signIn({ role: "owner" });
  const known = await makeClient({ companyName: "Hotel Linde", email: "info@test.invalid" });
  const page = await NewClientPage(search({ terug: "dienst" }));
  const typed = { companyName: "Linde Hotel BV", email: "INFO@test.invalid" };

  const first = await add(page, typed);
  assert.equal(first.to, null);
  assert.match(first.answer!.error, /staat er misschien al.* nog niets toegevoegd/);
  assert.deepEqual(first.answer!.same!.map((m) => [m.id, m.name, m.href]), [[known.id, "Hotel Linde", `/admin/business/clients/${known.id}`]]);
  assert.equal(first.answer!.mayDecide, true);

  // The list came back, but nobody ticked the box.
  assert.equal((await add(page, { ...typed, seen: known.id })).to, null);
  // A colleague added another one in the meantime: that one was not looked at yet.
  const newer = await makeClient({ companyName: "Linde Catering", email: "info@test.invalid" });
  const second = await add(page, { ...typed, seen: known.id, again: "on" });
  assert.deepEqual(second.answer!.same!.map((m) => m.id).sort(), [known.id, newer.id].sort());
  assert.equal((await db.select().from(clients)).length, 2);

  const third = await add(page, { ...typed, seen: [known.id, newer.id], again: "on" });
  assert.match(third.to!, /shifts\/new\?clientId=/);
  assert.equal((await db.select().from(clients)).length, 3);
});

test("another way to write the name is a question too, and a client that was removed is not", async () => {
  await signIn({ role: "owner" });
  await makeClient({ companyName: "Hotel Linde B.V.", email: null });
  await makeClient({ companyName: "Zaal Wilg", email: "wilg@test.invalid", deletedAt: new Date() });
  const page = await NewClientPage(search());
  for (const companyName of ["hotel linde bv", "LINDE", "Linde, Hotel."]) {
    assert.deepEqual((await add(page, { companyName })).answer?.same?.map((m) => m.name), ["Hotel Linde B.V."], companyName);
  }
  assert.match((await add(page, { companyName: "Zaal Wilg", email: "wilg@test.invalid" })).to!, /ok=saved/);
});

test("somebody with a request in the inbox is added once: the inbox then asks whether it is the same one", async () => {
  const user = await signIn({ role: "owner" });
  const [request] = await db
    .insert(clientSubmissions)
    .values({ externalId: "k-1", rawPayload: {}, companyName: "Hotel Linde", email: "info@test.invalid" })
    .returning();
  assert.match((await add(await NewClientPage(search()), { companyName: "Hotel Linde", email: "info@test.invalid" })).to!, /ok=saved/);
  const rights = new Set(["clients.read", "clients.write"]);
  const converted = await convertClientSubmission(request!.id, { userId: user.id, rights, via: "office" });
  assert.ok(!converted.ok && converted.reason === "same");
  assert.equal((await db.select().from(clients)).length, 1);
});

test("two people add the same chef at the same moment: one is added, the other gets the question", async () => {
  await signIn({ role: "owner" });
  const page = await NewChefPage();
  const both = await Promise.all([1, 2].map(() => add(page, { fullName: "Sam Voorbeeld", phone: "0612345678" })));
  assert.equal(both.filter((r) => r.to).length, 1);
  assert.equal(both.filter((r) => r.answer?.same?.length === 1).length, 1);
  assert.equal((await db.select().from(chefs)).length, 1);
});

/* ----- who may do and see what -------------------------------------------- */

const PLANNER = { role: "planner" };

test("a planner adds chefs, sees no button for a client and gets that page refused", async () => {
  await signIn(PLANNER);
  await makeClient({ companyName: "Hotel Linde" });
  assert.match(await show(await ChefsPage(search()), "/admin/business/chefs"), /href="\/admin\/business\/chefs\/new"/);
  const shift = await show(await NewShiftPage(search()), "/admin/business/shifts/new");
  assert.match(shift, /Hotel Linde/);
  assert.doesNotMatch(shift, /clients\/new/);
  assert.doesNotMatch(await redirectOf(NewClientPage(search())), /clients/);
  const { to } = await add(await NewChefPage(), { fullName: "Sam Voorbeeld", phone: "0612345678" });
  assert.match(to!, /^\/admin\/business\/chefs\//);
});

test("without clients the planner reads whom to ask, without a way that is closed", async () => {
  await signIn(PLANNER);
  const text = await show(await NewShiftPage(search()), "/admin/business/shifts/new");
  assert.match(text, /Vraag een collega die klanten mag toevoegen/);
  assert.doesNotMatch(text, /clients\/new/);
});

test("the button on a page that was open does not work for somebody without the right", async () => {
  await signIn({ role: "owner" });
  const [client, chef] = [await NewClientPage(search()), await NewChefPage()];
  await signIn({ role: "reader", grants: [] });
  assert.doesNotMatch((await add(client, { companyName: "Hotel Linde" })).to!, /clients/);
  assert.doesNotMatch((await add(chef, { fullName: "Sam Voorbeeld", phone: "0612345678" })).to!, /chefs/);
  assert.deepEqual([await db.select().from(clients), await db.select().from(chefs)], [[], []]);
});

test("who may only look at chefs has no button to add one", async () => {
  await signIn({ role: "reader", grants: ["chefs.read"] });
  assert.doesNotMatch(await show(await ChefsPage(search()), "/admin/business/chefs"), /chefs\/new|Chef toevoegen/);
});

test("who may not see chefs reads that there is one, not who, and cannot say that it is somebody else", async () => {
  await signIn({ role: "helper", grants: ["chefs.write"] });
  const known = await makeChef({ fullName: "Sanne Geheim", email: "sanne@test.invalid" });
  const page = await NewChefPage();
  const typed = { fullName: "Sam Voorbeeld", email: "sanne@test.invalid" };
  const { answer } = await add(page, typed);
  assert.doesNotMatch(JSON.stringify(answer), /Geheim/);
  assert.equal(answer!.mayDecide, false);
  assert.equal((await add(page, { ...typed, seen: known.id, again: "on" })).to, null);
  assert.equal((await db.select().from(chefs)).length, 1);
});

/* ----- the lists ----------------------------------------------------------- */

test("the client list finds a name however it is typed, and has the button to add one", async () => {
  await signIn({ role: "owner" });
  await makeClient({ companyName: "Hotel Amstel", status: "active", contactName: "Eva Test", email: "Post@Test.invalid", city: "Teststad" });
  await makeClient({ companyName: "Zaal Wilg", status: "active", contactName: null, email: null, city: null });
  for (const q of ["amstel", "AMSTEL", "eva", "post@", "teststad"]) {
    const html = await show(await ClientsPage(search({ q })), "/admin/business/clients");
    assert.match(html, /Hotel Amstel/, q);
    assert.doesNotMatch(html, /Zaal Wilg/, q);
    assert.match(html, /href="\/admin\/business\/clients\/new"[^>]*>Klant toevoegen</);
  }
});

test("nothing found says which part was searched, and how somebody gets on the list", async () => {
  await signIn({ role: "owner" });
  await makeClient({ companyName: "Hotel Linde", status: "prospect" });
  const html = await show(await ClientsPage(search({ q: "linde" })), "/admin/business/clients");
  assert.match(words(html), /Je ziet nu alleen ‘Actief’\. Zoek in alle klanten \. Een klant komt erbij vanuit de inbox of met de knop ‘Klant toevoegen’/);
  assert.match(html, /href="\/admin\/business\/clients\?status=all&amp;q=linde"/);
  assert.match(await show(await ClientsPage(search({ q: "linde", status: "all" })), "/"), /Hotel Linde/);
});

/* ----- an address that somebody else has too ------------------------------- */

test("a changed address that another client has is saved only after the tick for that address", async () => {
  await signIn({ role: "owner" });
  const other = await makeClient({ companyName: "Hotel Zuid", email: "zuid@test.invalid", billingEmail: "geld@test.invalid" });
  await db.insert(clientContacts).values({ clientId: other.id, name: "Plan", email: "plan@test.invalid", role: "planning" });
  const mine = await makeClient({ companyName: "Hotel Noord", email: "noord@test.invalid" });
  const now = async () => (await db.select().from(clients).where(eq(clients.id, mine.id)))[0]!;
  const fields = { companyName: "Hotel Noord", status: "active", phone: "020 1", email: "" };

  for (const email of ["Zuid@Test.invalid", "geld@test.invalid", "plan@test.invalid"]) {
    const refusal = await save(await ClientPage(at(mine.id)), { ...fields, email });
    assert.match(refusal, new RegExp(`^Er is niets opgeslagen: ${email.toLowerCase()} staat ook bij Hotel Zuid\\.`));
    // Ticked for another address.
    assert.match(await save(await ClientPage(at(mine.id)), { ...fields, email, sharedEmail: "x@test.invalid" }), /niets opgeslagen/);
  }
  assert.deepEqual([(await now()).email, (await now()).phone], ["noord@test.invalid", null]);

  const email = "zuid@test.invalid";
  assert.match(await save(await ClientPage(at(mine.id)), { ...fields, email, sharedEmail: "Zuid@Test.invalid" }), /ok=saved/);
  assert.equal((await now()).email, email);
  // It stays shared: changing something else later is not asked about again.
  assert.match(await save(await ClientPage(at(mine.id)), { ...fields, email, phone: "020 2" }), /ok=saved/);
  assert.equal((await now()).phone, "020 2");
});

test("an address of their own, or a new one, is no question", async () => {
  await signIn({ role: "owner" });
  const mine = await makeClient({ companyName: "Hotel Noord", email: "Noord@Test.invalid", billingEmail: "geld@test.invalid" });
  await db.insert(clientContacts).values({ clientId: mine.id, name: "Plan", email: "plan@test.invalid", role: "planning" });
  await makeClient({ companyName: "Hotel Zuid", email: "noord@test.invalid" });
  for (const email of ["noord@test.invalid", "geld@test.invalid", "plan@test.invalid", "nieuw@test.invalid", ""]) {
    assert.match(await save(await ClientPage(at(mine.id)), { companyName: "Hotel Noord", status: "active", email }), /ok=saved/, email);
  }
});

test("the same question for a chef", async () => {
  await signIn({ role: "owner" });
  await makeChef({ fullName: "Sanne Ander", email: "sanne@test.invalid" });
  const user = await makeUser({ email: "office@test.invalid" });
  const mine = await makeChef({ fullName: "Sam Voorbeeld", email: "sam@test.invalid" });
  const fields = { fullName: "Sam Voorbeeld", status: "active" };
  const refusal = await save(await ChefPage(at(mine.id)), { ...fields, email: "sanne@test.invalid" });
  assert.match(refusal, /sanne@test\.invalid staat ook bij Sanne Ander\. Is dat zo bedoeld\?/);
  assert.match(await save(await ChefPage(at(mine.id)), { ...fields, email: "sanne@test.invalid", sharedEmail: "sanne@test.invalid" }), /ok=saved/);
  // A login without a chef profile is no other chef.
  assert.match(await save(await ChefPage(at(mine.id)), { ...fields, email: user.email }), /ok=saved/);
});
