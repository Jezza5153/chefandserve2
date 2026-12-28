/** Adding a chef or client: who could it already be, who decides, and never the same one twice. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  auditLog,
  chefs,
  chefSubmissions,
  clientContacts,
  clients,
  clientSubmissions,
  notifications,
  privacyErasureTombstones,
  users,
} from "@/lib/db/schema";
import {
  convertChefSubmission,
  convertClientSubmission,
  differences,
  loadSubmission,
  refusalText,
} from "@/lib/domain/conversions";
import { createChef, createClient, findSame, type By } from "@/lib/domain/new-people";
import { originText } from "@/lib/domain/origin-label";
import { tombstoneHash } from "@/lib/domain/privacy-subject";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser } from "../_support/factories";
import { mails, transaction } from "../_support/preload";

useDatabase();

const ALL = new Set(["chefs.read", "chefs.write", "clients.read", "clients.write"]);
const office = async (more: Partial<By> = {}): Promise<By> => ({ userId: (await makeUser()).id, rights: ALL, via: "office", ...more });
const idsOf = async (...args: Parameters<typeof findSame>) => (await findSame(...args)).map((match) => match.id);

let n = 0;
async function application(v: Partial<typeof chefSubmissions.$inferInsert> = {}) {
  const [row] = await db.insert(chefSubmissions).values({ externalId: `c-${++n}`, rawPayload: {}, ...v }).returning();
  return row!;
}
async function request(v: Partial<typeof clientSubmissions.$inferInsert> = {}) {
  const [row] = await db.insert(clientSubmissions).values({ externalId: `k-${++n}`, rawPayload: {}, ...v }).returning();
  return row!;
}
const readChef = async (id: string) => (await db.select().from(chefs).where(eq(chefs.id, id)))[0]!;
const readClient = async (id: string) => (await db.select().from(clients).where(eq(clients.id, id)))[0]!;

/** Somebody else is just ahead: `rival` is done when the transaction of `action` begins. */
async function rivalFirst<T>(rival: () => Promise<unknown>, action: () => Promise<T>): Promise<T> {
  const run = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = run;
    await rival();
    return run(fn);
  };
  try {
    return await action();
  } finally {
    transaction.run = run;
  }
}

/* ----- who could it be ---------------------------------------------------- */

test("the same address or number is found however it was typed", async () => {
  const chef = await makeChef({ email: "Kok@Test.invalid", phone: "06-12 34 56 78" });
  await makeChef({ phone: "06-87654321" });
  assert.deepEqual(await idsOf("chef", { email: "  KOK@test.INVALID " }, ALL), [chef.id]);
  for (const phone of ["0612345678", "0031 6 12345678", "+31 (0)6 12345678", "+31612345678"]) {
    assert.deepEqual(await idsOf("chef", { phone }, ALL), [chef.id], phone);
  }
  const [match] = await findSame("chef", { email: "kok@test.invalid", phone: "0612345678" }, ALL);
  assert.equal(match!.why, "zelfde e-mailadres, zelfde telefoonnummer");
  assert.equal(match!.href, `/admin/business/chefs/${chef.id}`);
  assert.deepEqual(await idsOf("chef", { name: "Iemand Anders", email: "ander@test.invalid", phone: "x" }, ALL), []);
});

test("a name is a hint when all its words are in the other name", async () => {
  const noord = await makeClient({ companyName: "Hotel Noord" });
  await makeClient({ companyName: "Hotel Zuid" });
  const trade = await makeClient({ companyName: "Beheer 12 BV", handelsnaam: "Brasserie Linde" });
  const [match] = await findSame("client", { name: "Noord Hotel BV" }, ALL);
  assert.equal(match!.id, noord.id);
  assert.equal(match!.why, "de naam lijkt erop");
  assert.deepEqual(await idsOf("client", { name: "Brasserie Linde" }, ALL), [trade.id]);
  assert.deepEqual(await idsOf("client", { name: "Hotel Oost" }, ALL), []);

  const chef = await makeChef({ fullName: "Sanne Voorbeeld" });
  assert.deepEqual(await idsOf("chef", { name: "voorbeeld, SANNE" }, ALL), [chef.id]);
  assert.deepEqual(await idsOf("chef", { name: "Sanne" }, ALL), [], "a first name says nothing");
  assert.deepEqual(await idsOf("chef", { name: "Sanne Anders" }, ALL), []);
});

test("accents, commas and the order of words make no other name", async () => {
  const chef = await makeChef({ fullName: "Renée Müller" });
  const short = await makeChef({ fullName: "Bo Li" });
  for (const name of ["Renee Muller", "RENE\u0301E MU\u0308LLER", "Muller, Renee"]) {
    assert.deepEqual(await idsOf("chef", { name }, ALL), [chef.id], name);
  }
  assert.deepEqual(await idsOf("chef", { name: "Li, Bó" }, ALL), [short.id]);
  assert.deepEqual(await idsOf("chef", { name: "Bo Lo" }, ALL), []);

  const cafe = await makeClient({ companyName: "Café Zoë" });
  const letter = await makeClient({ companyName: "Hotel W" });
  await makeClient({ companyName: "-" });
  assert.deepEqual(await idsOf("client", { name: "Cafe Zoe" }, ALL), [cafe.id]);
  assert.deepEqual(await idsOf("client", { name: "W Hotel" }, ALL), [letter.id]);
  assert.deepEqual(await idsOf("client", { name: "Hotel V" }, ALL), []);
  assert.deepEqual(await idsOf("client", { name: "?" }, ALL), [], "no word is not the same name");
});

test("somebody with the same address stands above somebody with the same name", async () => {
  const name = await makeClient({ companyName: "Brasserie Linde" });
  const mail = await makeClient({ companyName: "Zaal Wilg", email: "info@test.invalid" });
  assert.deepEqual(await idsOf("client", { name: "Brasserie Linde", email: "info@test.invalid" }, ALL), [mail.id, name.id]);
});

test("of many names that look like it, the closest ones are shown", async () => {
  for (const area of ["Oost", "West", "Zuid", "Centrum"]) await makeClient({ companyName: `Amsterdam ${area}` });
  const same = await makeClient({ companyName: "NH - Amsterdam" });
  const near = await makeClient({ companyName: "Zaal NH Amsterdam" });
  const names = (await findSame("client", { name: "NH Amsterdam" }, ALL)).map((match) => match.name);
  assert.equal(names.length, 5);
  assert.deepEqual(names.slice(0, 2), [same.companyName, near.companyName]);
});

test("a client is also found through a contact, the invoice address and the login", async () => {
  const user = await makeUser({ kind: "client", email: "login@test.invalid" });
  const client = await makeClient({ billingEmail: "facturen@test.invalid", userId: user.id });
  await db.insert(clientContacts).values({ clientId: client.id, role: "onsite", name: "Contact", email: "Chef@test.invalid", phone: "06-11112222" });
  for (const [who, why] of [
    [{ email: "facturen@test.invalid" }, /zelfde e-mailadres/],
    [{ email: "chef@test.invalid" }, /contactpersoon heeft dit e-mailadres/],
    [{ phone: "+31611112222" }, /contactpersoon heeft dit telefoonnummer/],
    [{ email: "login@test.invalid" }, /logt in met dit e-mailadres/],
  ] as const) {
    const same = await findSame("client", who, ALL);
    assert.deepEqual(same.map((match) => match.id), [client.id]);
    assert.match(same[0]!.why, why);
  }
});

test("two addresses in one field are two addresses, on either side", async () => {
  const one = await makeClient({ email: "Info@test.invalid; plan@test.invalid" });
  const two = await makeClient({ email: "Balie <balie@test.invalid>" });
  for (const [email, ids] of [
    ["plan@test.invalid", [one.id]],
    ["nieuw@test.invalid, balie@test.invalid", [two.id]],
    ["balie@test.invalid info@test.invalid", [one.id, two.id]],
    ["nfo@test.invalid", []],
  ] as const) {
    assert.deepEqual((await idsOf("client", { email }, ALL)).sort(), [...ids].sort(), email);
  }
});

test("a login of somebody else is said without a name, and nothing can be linked", async () => {
  await makeUser({ kind: "internal", email: "kantoor@test.invalid", name: "Collega" });
  const [match] = await findSame("chef", { email: "kantoor@test.invalid" }, ALL);
  assert.equal(match!.record, false);
  assert.equal(match!.name, null);
  assert.match(match!.why, /al de login van iemand van kantoor/);
  const by = await office();
  const row = await application({ fullName: "Nieuw Persoon", email: "kantoor@test.invalid" });
  const linked = await convertChefSubmission(row.id, { ...by, linkTo: match!.id });
  assert.equal(linked.ok, false);
  assert.equal((await db.select().from(chefs)).length, 0);
});

test("a login that nobody uses is no reason to ask, the login of a removed chef is", async () => {
  const user = await makeUser({ kind: "chef", email: "kok@test.invalid" });
  assert.deepEqual(await findSame("chef", { email: "kok@test.invalid" }, ALL), [], "an invitation can use it");
  await makeChef({ email: "oud@test.invalid", userId: user.id, deletedAt: new Date() });
  const [match] = await findSame("chef", { email: "kok@test.invalid" }, ALL);
  assert.deepEqual([match!.id, match!.record], [user.id, false]);
});

test("a chef and a client may have one address, and never become one", async () => {
  const user = await makeUser({ kind: "client", email: "zaak@test.invalid" });
  const client = await makeClient({ companyName: "Restaurant Wilg", email: "zaak@test.invalid", userId: user.id });
  const by = await office();
  const row = await application({ fullName: "Sanne Voorbeeld", email: "Zaak@test.invalid" });
  const asked = await convertChefSubmission(row.id, by);
  assert.ok(!asked.ok && asked.reason === "same");
  assert.deepEqual(asked.same.map((match) => [match.id, match.record, match.name]), [[user.id, false, null]]);
  assert.match(asked.same[0]!.why, /de login van een klant/);
  assert.equal(
    refusalText("chef", asked),
    "Er is iets met dit e-mailadres. Lees het eerst. Er is nog niets toegevoegd. Gevonden: Dit e-mailadres is al de login van een klant. " +
      "Uitnodigen voor het portaal kan er niet mee. Open de aanmelding in de inbox en kies daar: koppelen of toch als nieuw toevoegen.",
  );
  assert.ok(!(await convertChefSubmission(row.id, { ...by, linkTo: client.id })).ok);

  const added = await convertChefSubmission(row.id, { ...by, seen: [user.id] });
  assert.ok(added.ok);
  assert.equal((await readChef(added.id)).userId, null, "the login stays with the client");
  assert.deepEqual(await readClient(client.id), client);

  // Without a login there is nothing in the way.
  const other = await makeClient({ companyName: "Brasserie Linde", email: "linde@test.invalid" });
  assert.ok((await convertChefSubmission((await application({ fullName: "Bo Li", email: other.email })).id, by)).ok);
});

test("a removed profile does not count, an erased person is asked about without a name", async () => {
  await makeChef({ fullName: "Verwijderde Kok", email: "weg@test.invalid", deletedAt: new Date() });
  await makeClient({ companyName: "Hotel Noord", email: "weg@test.invalid", deletedAt: new Date() });
  assert.deepEqual(await findSame("chef", { name: "Verwijderde Kok", email: "weg@test.invalid" }, ALL), []);
  assert.deepEqual(await findSame("client", { name: "Hotel Noord", email: "weg@test.invalid" }, ALL), []);
  await db.insert(privacyErasureTombstones).values({ hashedEmail: tombstoneHash("weg@test.invalid") });
  const [match] = await findSame("chef", { email: "Weg@test.invalid" }, ALL);
  assert.deepEqual([match!.id, match!.record, match!.name], ["erased", false, null]);
  assert.match(match!.why, /vroeg eerder om verwijdering/);
});

test("who may not know a client gets no name, and cannot say it is another one", async () => {
  const client = await makeClient({ companyName: "Hotel Noord", email: "info@test.invalid" });
  const rights = new Set(["inbox.triage"]);
  const [match] = await findSame("client", { email: "info@test.invalid" }, rights);
  assert.deepEqual([match!.name, match!.href], [null, null]);
  const by = await office({ rights, seen: [client.id] });
  const fields = { companyName: "Restaurant Wilg", email: "info@test.invalid" };
  const res = await createClient({ ...by, fields });
  assert.ok(!res.ok);
  assert.match(res.error, /Vraag iemand die dat wel mag/);
  const row = await request({ companyName: "Restaurant Wilg", email: "info@test.invalid" });
  assert.ok(!(await convertClientSubmission(row.id, { ...by, linkTo: client.id })).ok, "nor that it is the same one");
  assert.equal((await db.select().from(clients)).length, 1);

  // Who plans picks a client by name for every new shift.
  const [seen] = await findSame("client", { email: "info@test.invalid" }, new Set(["shifts.write"]));
  assert.deepEqual([seen!.name, seen!.href], ["Hotel Noord", null]);
});

/* ----- adding by hand ----------------------------------------------------- */

test("a chef added by the office starts at the beginning, and nobody hears of it", async () => {
  const by = await office();
  const before = (await db.select().from(users)).length;
  const res = await createChef({ ...by, fields: { fullName: "  Sanne Voorbeeld ", email: " Sanne@Test.invalid", phone: "06-12345678" } });
  assert.ok(res.ok);
  const chef = await readChef(res.id);
  assert.deepEqual([chef.fullName, chef.email, chef.status, chef.createdBy], ["Sanne Voorbeeld", "sanne@test.invalid", "onboarding", by.userId]);
  const client = await createClient({ ...by, fields: { companyName: "Restaurant Wilg", city: "Utrecht" } });
  assert.ok(client.ok);
  assert.equal((await readClient(client.id)).status, "prospect");

  assert.equal(chef.userId, null);
  assert.equal((await db.select().from(users)).length, before);
  assert.equal((await db.select().from(notifications)).length, 0);
  assert.equal(mails.length, 0);
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "chefs.create"));
  assert.deepEqual([log!.resourceId, log!.after], [res.id, { fullName: "Sanne Voorbeeld", via: "office" }]);
});

test("what is typed wrong or missing is said, and nothing is added", async () => {
  const by = await office();
  const add = async (fields: Partial<Parameters<typeof createChef>[0]["fields"]>) => {
    const res = await createChef({ ...by, fields: { fullName: "Sanne Voorbeeld", email: "s@test.invalid", ...fields } });
    return res.ok ? "added" : res.error;
  };
  assert.match(await add({ fullName: " " }), /naam/);
  assert.match(await add({ email: "", phone: " " }), /e-mailadres of een telefoonnummer/);
  assert.match(await add({ email: "sanne@test" }), /e-mailadres klopt niet/);
  assert.match(await add({ phone: "12" }), /telefoonnummer klopt niet/);
  assert.match(await add({ hourlyRateMinCents: 3000, hourlyRateMaxCents: 2500 }), /laagste uurtarief/);
  const client = await createClient({ ...by, fields: { companyName: "" } });
  assert.ok(!client.ok && /bedrijf/.test(client.error));
  assert.equal((await db.select().from(chefs)).length + (await db.select().from(clients)).length, 0);
});

test("two branches may share a number: after a look both are there", async () => {
  const first = await makeClient({ companyName: "Hotel Noord", phone: "020-1234567" });
  const by = await office();
  const fields = { companyName: "Restaurant Wilg", phone: "0201234567" };
  const asked = await createClient({ ...by, fields });
  assert.ok(!asked.ok);
  assert.match(asked.error, /staat er misschien al/);
  assert.deepEqual(asked.same!.map((match) => match.id), [first.id]);
  assert.equal((await db.select().from(clients)).length, 1);

  const added = await createClient({ ...by, fields, seen: [first.id] });
  assert.ok(added.ok);
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "clients.create"));
  assert.deepEqual((log!.after as { notTheSameAs: string[] }).notTheSameAs, [first.id]);
});

test("a match that came after the look is asked about again", async () => {
  const first = await makeChef({ phone: "0612345678" });
  const by = await office();
  const fields = { fullName: "Sanne Voorbeeld", phone: "06-12345678" };
  const second = () => makeChef({ fullName: "S. Voorbeeld", phone: "+31612345678" });
  const res = await rivalFirst(second, () => createChef({ ...by, fields, seen: [first.id] }));
  assert.ok(!res.ok);
  assert.equal(res.same!.length, 2);
  assert.equal((await db.select().from(chefs)).length, 2);
});

test("the same form sent twice at once gives one chef", async () => {
  const by = await office();
  const send = () => createChef({ ...by, fields: { fullName: "Sanne Voorbeeld", email: "s@test.invalid" } });
  const late = await rivalFirst(send, send);
  assert.ok(!late.ok);
  assert.match(late.same![0]!.why, /zelfde e-mailadres, de naam lijkt erop/);
  assert.equal((await db.select().from(chefs)).length, 1);
});

/* ----- from the inbox ----------------------------------------------------- */

test("an application becomes one chef, however often it is pressed", async () => {
  const by = await office();
  const origin = { landing: "/werken-als-chef", referrer: "google.nl" };
  const row = await application({ fullName: "Sanne Voorbeeld", email: "s@test.invalid", locationPreference: "Utrecht", origin });
  const press = () => convertChefSubmission(row.id, by);
  const late = await rivalFirst(press, press);
  assert.ok(late.ok);
  assert.equal(late.how, "already");
  const all = await db.select().from(chefs);
  assert.equal(all.length, 1);
  assert.deepEqual([all[0]!.id, all[0]!.city, all[0]!.origin, all[0]!.sourceSubmissionId], [late.id, "Utrecht", origin, row.id]);
  const [after] = await db.select().from(chefSubmissions);
  assert.deepEqual([after!.status, after!.convertedToChefId, after!.triagedBy], ["converted", late.id, by.userId]);
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(notifications)).length, 0);
});

test("two applications of one person: the second is a question", async () => {
  const by = await office();
  const first = await application({ fullName: "Sanne Voorbeeld", email: "s@test.invalid" });
  const second = await application({ fullName: "S. Voorbeeld", email: "S@test.invalid" });
  const late = await rivalFirst(() => convertChefSubmission(first.id, by), () => convertChefSubmission(second.id, by));
  assert.ok(!late.ok);
  assert.equal(late.reason, "same");
  assert.equal((await db.select().from(chefs)).length, 1);
  assert.equal((await loadSubmission("chef", second.id))!.row.status, "new");
});

test("linking changes nothing in the profile, and says what is different", async () => {
  const chef = await makeChef({ fullName: "Sanne Voorbeeld", email: "s@test.invalid", phone: "06-11112222", hourlyRateMinCents: 3100, city: null });
  const by = await office();
  const origin = { landing: "/sollicitatie" };
  const row = await application({
    fullName: "Sanne Voorbeeld", email: "S@test.invalid", phone: "06-33334444", locationPreference: "Utrecht", origin,
  });
  const unlike = (await differences((await loadSubmission("chef", row.id))!, [chef.id])).get(chef.id);
  assert.deepEqual(unlike, [
    { label: "Telefoon", form: "06-33334444", here: "06-11112222" },
    { label: "Plaats", form: "Utrecht", here: null },
  ]);

  const linked = await convertChefSubmission(row.id, { ...by, linkTo: chef.id });
  assert.deepEqual(linked, { ok: true, id: chef.id, how: "linked" });
  const after = await readChef(chef.id);
  assert.deepEqual({ ...after, origin: null }, chef);
  assert.deepEqual(after.origin, origin);
  assert.equal((await db.select().from(chefs)).length, 1);
  assert.equal((await loadSubmission("chef", row.id))!.row.status, "converted");
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "intake.linked"));
  assert.equal(log!.resourceId, row.id);

  // The first contact counts.
  const again = await application({ email: "s@test.invalid", origin: { landing: "/chef-inhuren" } });
  assert.ok((await convertChefSubmission(again.id, { ...by, linkTo: chef.id })).ok);
  assert.deepEqual((await readChef(chef.id)).origin, origin);
});

test("a request makes one client, and a later one is linked to it as it stands", async () => {
  const by = await office();
  const origin = { landing: "/chef-inhuren" };
  const first = await request({ companyName: "Restaurant Wilg", email: "Wilg@test.invalid", phone: "06-12345678", origin });
  const press = () => convertClientSubmission(first.id, by);
  const late = await rivalFirst(press, press);
  assert.ok(late.ok && late.how === "already");
  const made = await readClient(late.id);
  assert.deepEqual([made.companyName, made.email, made.origin, made.sourceSubmissionId], ["Restaurant Wilg", "wilg@test.invalid", origin, first.id]);

  const later = await request({ companyName: "Wilg BV", phone: "+31 6 12345678", location: "Utrecht", origin: { landing: "/contact-us" } });
  assert.deepEqual(await convertClientSubmission(later.id, { ...by, linkTo: made.id }), { ok: true, id: made.id, how: "linked" });
  assert.deepEqual(await readClient(made.id), made);
  assert.equal((await db.select().from(clients)).length, 1);
  for (const row of await db.select().from(clientSubmissions)) {
    assert.deepEqual([row.status, row.convertedToClientId, row.triagedBy], ["converted", made.id, by.userId]);
  }
});

test("only somebody who looks like it can be linked", async () => {
  const other = await makeClient({ companyName: "Hotel Zuid" });
  const row = await request({ companyName: "Restaurant Wilg", email: "wilg@test.invalid" });
  const res = await convertClientSubmission(row.id, { ...(await office()), linkTo: other.id });
  assert.ok(!res.ok);
  assert.equal(res.reason, "changed");
  assert.equal((await loadSubmission("client", row.id))!.row.status, "new");
});

test("a town becomes the town of the client, a street its address", async () => {
  const by = await office();
  const place = async (companyName: string, location: string) => {
    const res = await convertClientSubmission((await request({ companyName, location })).id, by);
    assert.ok(res.ok);
    const { city, address } = await readClient(res.id);
    return { city, address };
  };
  assert.deepEqual(await place("Restaurant Wilg", " Den Haag "), { city: "Den Haag", address: null });
  assert.deepEqual(await place("Brasserie Linde", "Dorpsstraat 1, Utrecht"), { city: null, address: "Dorpsstraat 1, Utrecht" });
});

test("a request of a client we have never becomes a second client", async () => {
  const client = await makeClient();
  const row = await request({ source: "client_portal", clientId: client.id, companyName: "Andere Naam", status: "triaged" });
  const res = await convertClientSubmission(row.id, await office());
  assert.deepEqual(res, { ok: false, reason: "known_client" });
  assert.equal((await db.select().from(clients)).length, 1);
});

test("what is already decided, or does not exist, is left alone", async () => {
  const by = await office();
  for (const status of ["rejected", "duplicate", "cancelled_by_client"] as const) {
    const row = await request({ companyName: "Restaurant Wilg", status });
    assert.deepEqual(await convertClientSubmission(row.id, by), { ok: false, reason: "handled" });
    assert.equal((await loadSubmission("client", row.id))!.row.status, status);
  }
  for (const id of ["0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", "geen-id"]) {
    assert.deepEqual(await convertChefSubmission(id, by), { ok: false, reason: "gone" });
  }
  assert.equal((await db.select().from(clients)).length, 0);
});

test("two forms without a name are not each other", async () => {
  const by = await office();
  // Not even an address: they can only be told apart by who sent them.
  for (let i = 0; i < 2; i++) {
    const res = await convertClientSubmission((await request({ email: "", phone: " " })).id, by);
    assert.ok(res.ok && res.how === "created");
    assert.deepEqual([(await readClient(res.id)).email, (await readClient(res.id)).phone], [null, null]);
  }
  assert.ok((await convertChefSubmission((await application({ email: "een@test.invalid" })).id, by)).ok);
  assert.ok((await convertChefSubmission((await application({ email: "twee@test.invalid" })).id, by)).ok);
});

/* ----- where somebody came from ------------------------------------------- */

test("where somebody came from reads as a sentence", () => {
  assert.equal(originText({ landing: "/chef-inhuren", referrer: "google.nl" }), "pagina Chef inhuren, vanaf google.nl");
  assert.equal(originText({ landing: "/", utm_source: "nieuwsbrief", utm_campaign: "zomer" }), "de voorpagina, via nieuwsbrief, campagne zomer");
  assert.equal(originText({ how: "telefoon" }), "Telefoon");
  assert.equal(originText({ landing: "/chef-inhuren", how: "aanbeveling" }), "pagina Chef inhuren, noemt zelf: Aanbeveling");
  for (const unknown of [null, undefined, {}]) assert.equal(originText(unknown), null);
});
