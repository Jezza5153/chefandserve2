/** The contacts of a client: who gets which mail, what the office sees about it, and changing them. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { and, asc, eq } from "drizzle-orm";

import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import ContactsPage from "@/app/(admin)/admin/business/clients/contacten/page";
import { sendHoursReminder } from "@/lib/ai/actions/send-hours-reminder";
import { db } from "@/lib/db/client";
import {
  auditLog,
  clientChangeRequests,
  clientContacts,
  clients,
  emailMessages,
  notificationPrefs,
  users,
} from "@/lib/db/schema";
import { decideClientChange } from "@/lib/domain/client-changes";
import { allContacts, alsoElsewhere, listContacts, mailRoutes, saveContact, versionOf } from "@/lib/domain/client-contacts";
import { EVENT_ROLE_MAP, recipientsForClient, type ClientEmailEvent } from "@/lib/domain/client-recipients";
import { sendInvoice } from "@/lib/domain/invoice-issue";
import { generateInvoiceForPeriod } from "@/lib/domain/invoicing";
import { sendClientConfirmation } from "@/lib/domain/placement-confirmation";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";
import { fillCompany } from "./_company";
import { form, makeWorkedJob } from "./_hours";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => void delete flags.CLIENT_TERMS_ENABLED);

type Contact = Partial<typeof clientContacts.$inferInsert>;
const addContact = (clientId: string, role: typeof clientContacts.$inferInsert.role, v: Contact = {}) =>
  db.insert(clientContacts).values({ clientId, role, name: `Contact ${role}`, email: `${role}@test.invalid`, ...v });
const routeOf = async (clientId: string, event: ClientEmailEvent) =>
  (await mailRoutes(clientId)).find((route) => route.event === event)!;

const page = async (id: string, query: Record<string, string> = {}) =>
  ClientPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const read = async (id: string, query?: Record<string, string>) =>
  words(await show(await page(id, query), `/admin/business/clients/${id}`));

/** Fill in the form of a contact and press the button: the refusal, or where it goes after saving. */
async function press(id: string, prop: "save" | "remove", fields: Record<string, string>) {
  const action = actionOf(await page(id), { prop }) as unknown as (was: null, data: FormData) => Promise<string>;
  return action(null, form(fields)).catch((e) => redirectOf(Promise.reject(e)));
}

/* ----- the list and the mail are the same --------------------------------- */

/** One client with a mail of every sort waiting, and the addresses each of them really went to. */
async function sendEverything(setup: (clientId: string) => Promise<unknown>) {
  await fillCompany();
  const actor = await makeUser();
  const signed = await makeWorkedJob({ status: "admin_approved" });
  const clientId = signed.client.id;
  const waiting = await makeWorkedJob({ status: "submitted", clientId });
  await db.update(clients).set({ address: "Kade 2", city: "Teststad" }).where(eq(clients.id, clientId));
  const shift = await makeShift({ clientId, status: "filled" });
  const booked = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const [request] = await db
    .insert(clientChangeRequests)
    .values({ clientId, field: "phone", currentValue: "1", proposedValue: "2" })
    .returning();
  const invoice = await generateInvoiceForPeriod({
    clientId, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"), actorUserId: actor.id,
  });
  assert.ok(invoice.ok && invoice.status === "created");
  await setup(clientId);

  const routes = await mailRoutes(clientId);
  const wentTo = async (action: () => Promise<unknown>) => {
    const before = mails.length;
    await action();
    return mails.slice(before).flatMap((mail) => mail.to).sort();
  };
  return {
    routes,
    sent: {
      hours_ready_to_sign: await wentTo(() => sendHoursReminder(waiting.hours.id)),
      shift_confirmed: await wentTo(() => sendClientConfirmation(booked.id)),
      generic: await wentTo(() =>
        decideClientChange({ requestId: request!.id, clientId, decidedBy: actor.id, decision: "rejected" }),
      ),
      invoice_sent: await wentTo(() =>
        sendInvoice({ invoiceId: invoice.invoiceId, actorUserId: actor.id, seenSentAt: null }),
      ),
    } satisfies Partial<Record<ClientEmailEvent, string[]>>,
  };
}

const MAIN = { email: "main@test.invalid", billingEmail: null };
const setClient = (id: string, v: Partial<typeof clients.$inferInsert>) => db.update(clients).set(v).where(eq(clients.id, id));

const SITUATIONS: Record<string, { setup: (id: string) => Promise<unknown>; sent: Record<string, string[]>; why: Record<string, string> }> = {
  "no contacts": {
    setup: (id) => setClient(id, { ...MAIN, billingEmail: "bill@test.invalid" }),
    sent: {
      hours_ready_to_sign: ["main@test.invalid"],
      shift_confirmed: ["main@test.invalid"],
      generic: ["main@test.invalid"],
      invoice_sent: ["bill@test.invalid"],
    },
    why: { hours_ready_to_sign: "hoofdadres", shift_confirmed: "hoofdadres", generic: "hoofdadres", invoice_sent: "factuur-e-mail" },
  },
  "a contact for some roles": {
    setup: async (id) => {
      await setClient(id, { ...MAIN, billingEmail: "bill@test.invalid" });
      for (const role of ["planning", "onsite", "finance"] as const) await addContact(id, role);
    },
    sent: {
      hours_ready_to_sign: ["main@test.invalid"],
      shift_confirmed: ["onsite@test.invalid", "planning@test.invalid"],
      generic: ["main@test.invalid"],
      invoice_sent: ["finance@test.invalid"],
    },
    why: {
      hours_ready_to_sign: "hoofdadres",
      shift_confirmed: "contactpersoon voor de planning en de werkvloer",
      generic: "hoofdadres",
      invoice_sent: "contactpersoon voor facturen",
    },
  },
  "a contact with the mail switched off, and one without an address": {
    setup: async (id) => {
      await setClient(id, MAIN);
      await addContact(id, "finance", { receivesNotifications: false });
      await addContact(id, "hours_approval", { email: " " });
      await addContact(id, "planning", { email: "onbekend" });
    },
    sent: {
      hours_ready_to_sign: ["main@test.invalid"],
      shift_confirmed: ["main@test.invalid"],
      generic: ["main@test.invalid"],
      invoice_sent: ["main@test.invalid"],
    },
    why: { hours_ready_to_sign: "hoofdadres", shift_confirmed: "hoofdadres", generic: "hoofdadres", invoice_sent: "hoofdadres" },
  },
  "only an address for invoices": {
    setup: (id) => setClient(id, { email: " ", billingEmail: "Bill@Test.invalid" }),
    sent: {
      hours_ready_to_sign: ["bill@test.invalid"],
      shift_confirmed: ["bill@test.invalid"],
      generic: ["bill@test.invalid"],
      invoice_sent: ["bill@test.invalid"],
    },
    why: {
      hours_ready_to_sign: "factuur-e-mail",
      shift_confirmed: "factuur-e-mail",
      generic: "factuur-e-mail",
      invoice_sent: "factuur-e-mail",
    },
  },
  "imported fields with two addresses, the same one twice, or a name in front": {
    setup: async (id) => {
      await setClient(id, { email: "Main@test.invalid; second@test.invalid", billingEmail: "Bill Test <bill@test.invalid>" });
      await addContact(id, "planning", { email: "Same@Test.invalid" });
      await addContact(id, "onsite", { email: "same@test.invalid, onbekend" });
      await addContact(id, "hours_approval", { email: "uren@" });
    },
    sent: {
      hours_ready_to_sign: ["main@test.invalid", "second@test.invalid"],
      shift_confirmed: ["same@test.invalid"],
      generic: ["main@test.invalid", "second@test.invalid"],
      invoice_sent: ["bill@test.invalid"],
    },
    why: {
      hours_ready_to_sign: "hoofdadres",
      shift_confirmed: "contactpersoon voor de planning en de werkvloer",
      generic: "hoofdadres",
      invoice_sent: "factuur-e-mail",
    },
  },
  "a client who switched two mails off": {
    setup: async (id) => {
      const user = await makeUser({ kind: "client" });
      await setClient(id, { ...MAIN, userId: user.id });
      await addContact(id, "planning");
      await db.insert(notificationPrefs).values({ userId: user.id, prefs: { shift_confirmed: false, hours_ready_to_sign: false } });
    },
    sent: { hours_ready_to_sign: [], shift_confirmed: [], generic: ["main@test.invalid"], invoice_sent: ["main@test.invalid"] },
    why: {
      hours_ready_to_sign: "de klant heeft deze mail zelf uitgezet",
      shift_confirmed: "de klant heeft deze mail zelf uitgezet",
      generic: "hoofdadres",
      invoice_sent: "hoofdadres",
    },
  },
  "no address at all": {
    setup: (id) => setClient(id, { email: null, billingEmail: null }),
    sent: { hours_ready_to_sign: [], shift_confirmed: [], generic: [], invoice_sent: [] },
    why: {
      hours_ready_to_sign: "er is geen e-mailadres",
      shift_confirmed: "er is geen e-mailadres",
      generic: "er is geen e-mailadres",
      invoice_sent: "er is geen e-mailadres",
    },
  },
};

for (const [name, { setup, sent: expected, why }] of Object.entries(SITUATIONS)) {
  test(`the list names who really gets the mail: ${name}`, async () => {
    const { routes, sent } = await sendEverything(setup);
    assert.deepEqual(sent, expected);
    const of = (event: string) => routes.find((route) => route.event === event)!;
    for (const event of Object.keys(expected)) {
      assert.deepEqual([...of(event).to].sort(), expected[event], event);
      assert.equal(of(event).why, why[event], event);
    }
  });
}

test("every kind of mail is in the list, with the address the senders get", async () => {
  const client = await makeClient();
  for (const role of ["planning", "emergency", "hours_approval"] as const) await addContact(client.id, role);
  const routes = await mailRoutes(client.id);
  const events = Object.keys(EVENT_ROLE_MAP) as ClientEmailEvent[];
  // A changed invoice address is told to the address that was replaced, never to a contact.
  assert.deepEqual(routes.map((r) => r.event).sort(), events.filter((event) => event !== "billing_email_changed").sort());
  for (const route of routes) assert.deepEqual(route.to, await recipientsForClient(client.id, route.event), route.event);
  assert.deepEqual((await routeOf(client.id, "client_shift_change_requested")).to, ["planning@test.invalid", "emergency@test.invalid"]);
});

/* ----- the page ----------------------------------------------------------- */

test("the client page shows the contacts in words and where every mail goes", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ email: "main@test.invalid", billingEmail: "bill@test.invalid" });
  let text = await read(client.id);
  assert.match(text, /Facturen: niemand .*Toevoegen/);
  assert.match(text, /Facturen en betalingsherinneringen: bill@test\.invalid \(factuur-e-mail\)/);
  assert.doesNotMatch(text, /Let op: facturen/);

  await addContact(client.id, "finance", { name: "Fien Test", title: "Boekhouding", phone: "020 1234567" });
  await addContact(client.id, "general_contact", { name: "Alg Test" });
  await addContact(client.id, "onsite", { name: "Vloer Test", receivesNotifications: false });
  text = await read(client.id);
  assert.match(text, /Facturen: Fien Test · Boekhouding · finance@test\.invalid · 020 1234567 /);
  assert.match(text, /Facturen en betalingsherinneringen: finance@test\.invalid \(contactpersoon voor facturen\)/);
  assert.match(text, /Let op: facturen gaan nu naar finance@test\.invalid, want er is een contactpersoon voor facturen\./);
  assert.match(text, /Algemeen: Alg Test · general_contact@test\.invalid Krijgt vanzelf geen mail\./);
  assert.match(text, /Op de werkvloer: Vloer Test · onsite@test\.invalid De mail staat uit voor deze persoon\./);
  assert.match(text, /Bevestiging van een chef: main@test\.invalid \(hoofdadres\)/);

  flags.CLIENT_TERMS_ENABLED = "true";
  assert.match(await read(client.id), /Bevestiging van een chef, met tarief: main@test\.invalid/);
});

test("a mail that reaches nobody is red, and says why", async () => {
  await signIn({ role: "owner" });
  const red = async (id: string) =>
    [...(await show(await page(id), "/")).matchAll(/<li class="text-red-700">(.*?)<\/li>/g)].map((m) => words(m[1]!));
  const reached = await makeClient();
  assert.deepEqual(await red(reached.id), []);
  const lost = await makeClient({ email: null });
  assert.equal((await red(lost.id)).length, (await mailRoutes(lost.id)).length);
  assert.match((await red(lost.id))[0]!, /niemand \(er is geen e-mailadres\)/);
});

test("the page tells where the client came from, and nothing when that is unknown", async () => {
  await signIn({ role: "owner" });
  const known = await makeClient({ origin: { landing: "/chef-inhuren", referrer: "google.nl" } });
  assert.match(await read(known.id), /Kwam binnen via: pagina Chef inhuren, vanaf google\.nl/);
  assert.doesNotMatch(await read((await makeClient()).id), /Kwam binnen via/);
});

/* ----- changing them ------------------------------------------------------ */

test("add, change and remove a contact: the answer says where the mail goes now", async () => {
  const user = await signIn({ role: "owner" });
  const client = await makeClient({ email: "main@test.invalid" });
  const fields = { role: "finance", seen: "", name: " Fien Test ", email: "Fien@Test.invalid", phone: "", title: "", mail: "on" };

  let to = await press(client.id, "save", fields);
  assert.equal(to, `/admin/business/clients/${client.id}?rol=finance&ok=contact_saved`);
  const answer = async (url: string) => read(client.id, Object.fromEntries(new URL(url, "https://app.test.invalid").searchParams));
  assert.match(
    await answer(to),
    /Contactpersoon opgeslagen\. Uren die klaar zijn, met het bedrag: gaat nu naar fien@test\.invalid .*Facturen en betalingsherinneringen: gaat nu naar fien@test\.invalid \(contactpersoon voor facturen\)\./,
  );
  const [added] = await listContacts(client.id);
  assert.deepEqual(
    [added!.name, added!.email, added!.phone, added!.receivesNotifications],
    ["Fien Test", "fien@test.invalid", null, true],
  );

  to = await press(client.id, "save", { ...fields, seen: versionOf(added), email: "fien2@test.invalid", mail: "" });
  assert.match(to, /ok=contact_saved/);
  const [changed, ...more] = await listContacts(client.id);
  assert.equal(more.length, 0, "one contact for each role");
  assert.deepEqual([changed!.id, changed!.email, changed!.receivesNotifications], [added!.id, "fien2@test.invalid", false]);

  to = await press(client.id, "remove", { role: "finance", seen: versionOf(changed) });
  assert.match(await answer(to), /Contactpersoon verwijderd\. .*Facturen en betalingsherinneringen: gaat nu naar main@test\.invalid \(hoofdadres\)\./);
  assert.deepEqual(await listContacts(client.id), []);

  const log = await db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.resource, "clients"), eq(auditLog.resourceId, client.id)))
    .orderBy(asc(auditLog.createdAt));
  assert.deepEqual(
    log.map((l) => [l.userId, l.action, l.after]),
    [
      [user.id, "clients.contact_saved", { role: "finance", changed: ["new"] }],
      [user.id, "clients.contact_saved", { role: "finance", changed: ["email", "receivesNotifications"] }],
      [user.id, "clients.contact_removed", { role: "finance", changed: ["removed"] }],
    ],
  );
  assert.doesNotMatch(JSON.stringify(log), /fien/i, "no person in the log");
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(emailMessages)).length, 0);
  assert.equal((await db.select().from(users)).length, 1, "a contact gets no login");
});

test("an address that another client has is saved, and the page names that client", async () => {
  await signIn({ role: "owner" });
  const save = async (email: string) => {
    const client = await makeClient({ email: "main@test.invalid" });
    const to = await press(client.id, "save", { role: "finance", seen: "", name: "Fien Test", email, mail: "on" });
    assert.match(to, /ok=contact_saved/, email);
    assert.equal((await listContacts(client.id)).length, 1);
    return read(client.id, Object.fromEntries(new URL(to, "https://app.test.invalid").searchParams));
  };
  await makeClient({ companyName: "Hotel Zuid", email: "zuid@test.invalid" });
  const west = await makeClient({ companyName: "Hotel West" });
  await addContact(west.id, "planning", { email: "plan@test.invalid" });

  assert.match(await save("Zuid@Test.invalid"), /opgeslagen\. .*Let op: dit e-mailadres staat ook bij Hotel Zuid \(zelfde e-mailadres\)\. Klopt dat, dan hoef je niets te doen\./);
  assert.match(await save("plan@test.invalid"), /staat ook bij Hotel West \(een contactpersoon heeft dit e-mailadres\)/);
  assert.doesNotMatch(await save("fien@test.invalid"), /staat ook bij/);
});

test("two addresses in one field: another client that has one of them is named, once", async () => {
  await signIn({ role: "owner" });
  const warning = async (email: string) => {
    const client = await makeClient({ email: `${email}, main@test.invalid` });
    await addContact(client.id, "finance", { email });
    const said = await alsoElsewhere((await listContacts(client.id))[0], new Set(["clients.read"]));
    await db.delete(clients).where(eq(clients.id, client.id));
    return said;
  };
  await makeClient({ companyName: "Hotel Zuid", email: "Zuid@test.invalid; info@test.invalid", billingEmail: "zuid@test.invalid" });
  const west = await makeClient({ companyName: "Hotel West", email: "west@test.invalid" });
  await addContact(west.id, "planning", { email: "plan@test.invalid, chef@test.invalid" });
  await makeClient({ companyName: "Hotel Weg", email: "weg@test.invalid, x@test.invalid", deletedAt: new Date() });

  // The field of the other client holds two of them.
  assert.match((await warning("info@test.invalid"))!, /^Let op: dit e-mailadres staat ook bij Hotel Zuid \([^)]*\)\. Klopt dat/);
  assert.match((await warning("chef@test.invalid"))!, /staat ook bij Hotel West \([^)]*\)\. Klopt dat/);
  // The field of this contact holds two, or a name in front, and both.
  assert.match((await warning("nieuw@test.invalid, west@test.invalid"))!, /staat ook bij Hotel West \([^)]*\)\. Klopt dat/);
  assert.match((await warning("Fien <info@test.invalid>; plan@test.invalid"))!, /Hotel Zuid \([^)]*\) en Hotel West|Hotel West \([^)]*\) en Hotel Zuid/);
  for (const nobody of ["weg@test.invalid", "nfo@test.invalid"]) assert.equal(await warning(nobody), null, nobody);
});

test("a mistake is named and saves nothing", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const good = { role: "finance", seen: "", name: "Fien", email: "fien@test.invalid" };
  for (const [wrong, sentence] of [
    [{ name: " " }, /^Naam: vul dit veld in\.$/],
    [{ email: "" }, /^E-mail: vul dit veld in\.$/],
    [{ email: "fien@" }, /^E-mail: dit is geen e-mailadres/],
    [{ role: "boss" }, /Kies eerst waar/],
  ] as const) {
    assert.match(await press(client.id, "save", { ...good, ...wrong }), sentence);
  }
  assert.deepEqual(await listContacts(client.id), []);
});

test("what a colleague changed in the meantime is not lost", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const mine = { role: "finance", seen: "", name: "Mijn", email: "mijn@test.invalid", mail: "on" };
  assert.match(await press(client.id, "save", mine), /ok=contact_saved/);
  const [first] = await listContacts(client.id);

  // Two pages were open with "nobody" and with the first version.
  assert.match(await press(client.id, "save", { ...mine, name: "Dubbel" }), /collega heeft deze contactpersoon net veranderd/);
  assert.match(await press(client.id, "save", { ...mine, name: "Nieuw", seen: versionOf(first) }), /ok=contact_saved/);
  assert.match(await press(client.id, "save", { ...mine, name: "Laat", seen: versionOf(first) }), /collega heeft/);
  assert.match(await press(client.id, "remove", { role: "finance", seen: versionOf(first) }), /collega heeft/);
  assert.deepEqual((await listContacts(client.id)).map((c) => c.name), ["Nieuw"]);

  // At the same moment: one of them wins, the other one hears it.
  const [now] = await listContacts(client.id);
  const actor = await makeUser();
  const both = await Promise.all(
    ["Een", "Twee"].map((name) =>
      saveContact({ clientId: client.id, form: form({ ...mine, name, seen: versionOf(now) }), editorUserId: actor.id }),
    ),
  );
  assert.equal(both.filter((r) => r.ok).length, 1);
});

test("a contact of another client stays as it is", async () => {
  await signIn({ role: "owner" });
  const [one, other] = [await makeClient(), await makeClient()];
  await addContact(other.id, "finance");
  const [theirs] = await listContacts(other.id);
  assert.match(await press(one.id, "remove", { role: "finance", seen: versionOf(theirs) }), /collega heeft/);
  assert.equal((await listContacts(other.id)).length, 1);

  await addContact(one.id, "finance");
  const [own] = await listContacts(one.id);
  assert.match(await press(one.id, "remove", { role: "finance", seen: versionOf(own) }), /ok=contact_removed/);
  assert.deepEqual([(await listContacts(one.id)).length, await listContacts(other.id)], [0, [theirs]]);
});

test("a new contact without the mail gets none: the mail stays where it was", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ email: "main@test.invalid" });
  const fields = { role: "finance", seen: "", name: "Fien", email: "fien@test.invalid" };
  assert.match(await press(client.id, "save", fields), /ok=contact_saved/);
  assert.deepEqual((await routeOf(client.id, "invoice_sent")).to, ["main@test.invalid"]);
});

test("a role without mail keeps its switch, so an old choice is not undone unseen", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  await addContact(client.id, "signing_authority", { receivesNotifications: false });
  const [was] = await listContacts(client.id);
  const fields = { role: "signing_authority", seen: versionOf(was), name: "Teken", email: "teken@test.invalid" };
  assert.match(await press(client.id, "save", fields), /ok=contact_saved/);
  assert.equal((await listContacts(client.id))[0]!.receivesNotifications, false);
});

test("only somebody who may change clients can press these buttons, and not for a removed client", async () => {
  const owner = await signIn({ role: "owner" });
  const client = await makeClient();
  await addContact(client.id, "finance");
  const [now] = await listContacts(client.id);
  const change = { role: "finance", seen: versionOf(now), name: "X", email: "x@test.invalid" };
  const open = await page(client.id);
  const buttons = (["save", "remove"] as const).map(
    (prop) => actionOf(open, { prop }) as unknown as (was: null, data: FormData) => Promise<string>,
  );
  await signIn({ role: "planner", grants: [] });
  for (const button of buttons) assert.doesNotMatch(await redirectOf(button(null, form(change))), /clients/);
  assert.deepEqual(await listContacts(client.id), [now]);

  await setClient(client.id, { deletedAt: new Date() });
  const late = await saveContact({ clientId: client.id, form: form(change), editorUserId: owner.id });
  assert.ok(!late.ok && /bestaat niet/.test(late.error));
});

/* ----- all clients on one page ------------------------------------------------ */

for (const [name, { setup }] of Object.entries(SITUATIONS)) {
  test(`the overview gives every contact the mails that really go there: ${name}`, async () => {
    const client = await makeClient();
    await setup(client.id);
    const routes = (await mailRoutes(client.id)).filter((route) => route.because === "contact");
    for (const contact of await allContacts()) {
      const address = contact.email.toLowerCase().split(",")[0]!;
      const mine = routes.filter((route) => EVENT_ROLE_MAP[route.event].includes(contact.role) && route.to.includes(address));
      assert.deepEqual(contact.gets, mine.map((route) => route.what), contact.role);
    }
  });
}

test("the overview shows every contact, and first where invoices go to another address than on the client page", async () => {
  await signIn({ role: "owner" });
  const [other, same, gone] = [
    await makeClient({ companyName: "Hotel B", email: "main@test.invalid", billingEmail: "bill@test.invalid" }),
    await makeClient({ companyName: "Hotel A", email: "a@test.invalid" }),
    await makeClient({ companyName: "Hotel Weg", deletedAt: new Date() }),
  ];
  await addContact(other.id, "finance", { name: "Fien Test", title: "Boekhouding" });
  await addContact(other.id, "planning", { name: "Piet Test", receivesNotifications: false });
  await addContact(other.id, "general_contact", { name: "Alg Test" });
  await addContact(same.id, "finance", { name: "Ans Test", email: "A@test.invalid" });
  await addContact(same.id, "hours_approval", { name: "Uur Test", email: "onbekend" });
  await addContact(gone.id, "finance");

  const html = await show(await ContactsPage(), "/admin/business/clients/contacten");
  const text = words(html);
  assert.match(text, /Facturen naar een ander adres dan op de klantpagina \(1\) Hotel B : naar finance@test\.invalid\. Op de klantpagina staat bill@test\.invalid/);
  assert.match(text, /Hotel A .*Ans Test .*Hotel B .*Fien Test/);
  assert.match(text, /Facturen: Fien Test · Boekhouding · finance@test\.invalid Krijgt: Uren die klaar zijn, met het bedrag · Facturen en betalingsherinneringen Laatst gewijzigd op \d/);
  assert.match(text, /Piet Test · planning@test\.invalid De mail staat uit voor deze persoon\./);
  assert.match(text, /Alg Test · general_contact@test\.invalid Krijgt vanzelf geen mail\./);
  assert.match(text, /Uur Test · onbekend Dit is geen goed e-mailadres/);
  assert.doesNotMatch(text, /Hotel Weg/);
  assert.ok(html.includes(`href="/admin/business/clients/${other.id}"`));
});

test("an address too many or too few for the invoices is on the list, and the same addresses are not", async () => {
  const added = async (email: string, client: Parameters<typeof makeClient>[0]) => {
    const { id } = await makeClient(client);
    await addContact(id, "finance", { email });
    const [contact] = await allContacts(id);
    assert.deepEqual((await routeOf(id, "invoice_sent")).because, "contact");
    return contact!.takesInvoicesFrom;
  };
  const bill = { billingEmail: "bill@test.invalid" };
  assert.equal(await added("bill@test.invalid, extra@test.invalid", bill), "bill@test.invalid");
  assert.equal(await added("bill@test.invalid", { billingEmail: "bill@test.invalid; books@test.invalid" }), "bill@test.invalid en books@test.invalid");
  assert.equal(await added("Bill@test.invalid", bill), null);
  assert.equal(await added("books@test.invalid bill@test.invalid", { billingEmail: "bill@test.invalid, books@test.invalid" }), null);
  assert.equal(await added("fien@test.invalid", { email: null }), null, "there is no other address");
});

test("the overview is closed for somebody who may not work with clients", async () => {
  await signIn({ role: "planner" });
  assert.doesNotMatch(await redirectOf(ContactsPage()), /contacten/);
});
