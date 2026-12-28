/** The assistant adds people, sets days and changes contacts with the functions of the office screens. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { prepareAction, type ActionCard } from "@/lib/ai/runtime/action-card";
import { db } from "@/lib/db/client";
import { auditLog, chefAvailability, chefs, clientContacts, clients, notificationPrefs, notifications, users } from "@/lib/db/schema";
import { periodInWords, setPeriods } from "@/lib/domain/chef-availability";
import { listContacts } from "@/lib/domain/client-contacts";
import { findSame } from "@/lib/domain/new-people";
import { addDaysToKey, amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";

import { calls, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { assistantOn, decide, send } from "./_assistant";
import { actor, ask, refusal, tools } from "./_tools";

useDatabase();

const day = (n: number) => addDaysToKey(amsterdamDayKey(new Date()), n);

type Ctx = Awaited<ReturnType<typeof actor>>;
/** What a person sees before saying yes, or why there is nothing to say yes to. */
async function cardOf(name: string, input: object, ctx: Ctx): Promise<ActionCard | string> {
  const prepared = await prepareAction(tools.get(name)!, input, ctx.actor.requestedByUserId);
  return prepared.ok ? prepared.card : prepared.error;
}
const lineOf = (card: ActionCard | string, label: string) => {
  assert.ok(typeof card !== "string", String(card));
  return card.lines.find((line) => line.label === label)?.value;
};
const nobodyHeard = async () => {
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(notifications)).length, 0);
};

/* ----- adding a chef or a client --------------------------------------------- */

const CHEF = {
  fullName: " Kees Test ", email: "Kees@Test.invalid", phone: "06 12345678", city: "Utrecht", vakniveau: "sous_chef",
  segments: ["hotel"], rateMin: "27,50", rateMax: "1.032,50", how: "telefoon",
};

test("a chef added by the assistant is the same as one from the form, and hears nothing", async () => {
  const ctx = await actor();
  const card = await cardOf("chefs.create", CHEF, ctx);
  assert.equal(lineOf(card, "E-mailadres"), "kees@test.invalid");
  assert.match(lineOf(card, "Tarief van")!, /27,50/);
  assert.match((card as ActionCard).warning!, /Niemand krijgt hiervan bericht\. Uitnodigen .* daarna/);

  const { data, summary } = await ask<{ chefId: string }>("chefs.create", CHEF, ctx);
  const [chef] = await db.select().from(chefs);
  assert.deepEqual(
    [chef!.id, chef!.fullName, chef!.email, chef!.status, chef!.vakniveau, chef!.segments, chef!.hourlyRateMinCents, chef!.hourlyRateMaxCents, chef!.origin, chef!.userId],
    [data.chefId, "Kees Test", "kees@test.invalid", "onboarding", "sous_chef", ["hotel"], 2750, 103_250, { how: "telefoon" }, null],
  );
  assert.match(summary, /Kees Test .*uitnodigen/);
  assert.doesNotMatch(JSON.stringify(data) + summary, /@|12345678|Utrecht/, "no address or number goes back");
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "chefs.create"));
  assert.deepEqual([log!.userId, log!.resourceId, (log!.after as { via: string }).via], [ctx.actor.requestedByUserId, chef!.id, "assistant"]);
  await nobodyHeard();
  assert.equal((await db.select().from(users)).length, 1, "no login");
});

test("a client added by the assistant starts as a prospect", async () => {
  const ctx = await actor();
  const input = { companyName: "Bistro Test", contactName: "Ans Test", phone: "020 1234567", address: "Kade 2", city: "Haarlem" };
  assert.equal(lineOf(await cardOf("clients.create", input, ctx), "Adres"), "Kade 2, Haarlem");
  const { data, summary } = await ask<{ clientId: string }>("clients.create", input, ctx);
  const [client] = await db.select().from(clients);
  assert.deepEqual(
    [client!.id, client!.companyName, client!.contactName, client!.status, client!.address],
    [data.clientId, "Bistro Test", "Ans Test", "prospect", "Kade 2"],
  );
  assert.doesNotMatch(JSON.stringify(data) + summary, /1234567|Kade/);
  await nobodyHeard();
});

test("somebody who looks alike stops it: the answer names who was found and where to go on", async () => {
  const ctx = await actor();
  const known = await makeChef({ fullName: "Daan Voorbeeld", email: "daan@test.invalid", phone: "0687654321" });
  const chef = { fullName: "D. Anders", email: "daan@test.invalid" };
  const hotel = await makeClient({ companyName: "Hotel Noorderlicht", phone: "0201112233" });
  const client = { companyName: "Noorderlicht", phone: "0205556677" };
  for (const [tool, input, name, why, screen] of [
    ["chefs.create", chef, known.fullName, "zelfde e-mailadres", "/admin/business/chefs/new"],
    ["clients.create", client, hotel.companyName, "de naam lijkt erop", "/admin/business/clients/new"],
  ] as const) {
    const noCard = await cardOf(tool, input, ctx);
    assert.equal(typeof noCard, "string", "nobody is asked to say yes to a likely double");
    for (const text of [noCard as string, await refusal(tool, input, ctx)]) {
      assert.match(text, /Er is nog niets toegevoegd/);
      assert.ok(text.includes(`Gevonden: ${name} (${why})`), text);
      assert.ok(text.includes(screen), text);
      assert.doesNotMatch(text, /@|0687654321|0201112233/, "only the name of who was found");
    }
  }
  assert.deepEqual([(await db.select().from(chefs)).length, (await db.select().from(clients)).length], [1, 1]);
});

test("who may not know who it is hears that there is somebody, not who", async () => {
  const ctx = await actor();
  const known = await makeClient({ companyName: "Hotel Noorderlicht" });
  ctx.actor.effectivePerms = new Set(["clients.write"]);
  const text = await refusal("clients.create", { companyName: "Hotel Noorderlicht" }, ctx);
  assert.match(text, /jij mag geen klanten bekijken/);
  assert.ok(!text.includes(known.companyName));
});

test("a wrong amount, address or number is said in words before anybody is asked to say yes", async () => {
  const ctx = await actor();
  for (const [change, words] of [
    [{ rateMin: "ongeveer 30" }, /Tarief van:/],
    [{ email: "kees@" }, /E-mail: dit is geen e-mailadres/],
    [{ phone: "12" }, /telefoonnummer klopt niet/],
    [{ email: "", phone: "" }, /e-mailadres of een telefoonnummer/],
    [{ rateMin: "40", rateMax: "30" }, /laagste uurtarief is hoger/],
  ] as const) {
    const card = await cardOf("chefs.create", { ...CHEF, ...change }, ctx);
    assert.ok(typeof card === "string" && words.test(card), JSON.stringify(card));
    assert.match(await refusal("chefs.create", { ...CHEF, ...change }, ctx), words);
  }
  assert.equal((await db.select().from(chefs)).length, 0);
});

test("the same chef asked for twice in one chat is there once, also when the name is spelled differently", async (t) => {
  assistantOn(t, [
    calls("chefs__create", CHEF),
    says("Goed."),
    calls("chefs__create", { fullName: "Cees Tést", phone: "+31 6 1234 5678" }),
    says("Die is er al."),
  ]);
  await signIn({ role: "owner" });
  const first = await send({ text: "Zet Kees Test erin" });
  assert.equal(first.actions!.length, 1);
  assert.equal((await db.select().from(chefs)).length, 0, "nothing without a yes");
  await decide(first.actions![0]!.id, "approve");
  const second = await send({ text: "Zet Cees Tést erin" });
  assert.deepEqual(second.actions, [], "nobody is asked to say yes to somebody who is there");
  assert.equal((await db.select().from(chefs)).length, 1);
});

test("while looking along as somebody else the assistant adds nobody and changes no day or contact", async (t) => {
  const [chef, client] = [await makeChef(), await makeClient()];
  assistantOn(t, [
    calls("chefs__create", CHEF),
    calls("chefs__set_availability", { chefId: chef.id, from: day(1), to: day(1), state: "blocked" }),
    calls("clients__save_contact", { clientId: client.id, role: "finance", name: "Fien Test", email: "fien@test.invalid" }),
    says("Dat kan nu niet."),
  ]);
  const me = await signIn({ role: "owner" });
  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.deepEqual((await send({ text: "Doe dit" })).actions, []);
  assert.deepEqual(
    [(await db.select().from(chefs)).length, (await db.select().from(chefAvailability)).length, (await db.select().from(clientContacts)).length],
    [1, 0, 0],
  );
});

/* ----- the days of a chef ------------------------------------------------------ */

test("the assistant blocks days as the office: the shift stays, and the answer names it", async () => {
  const ctx = await actor();
  const client = await makeClient();
  const chef = await makeChef();
  const shift = await makeShift({ clientId: client.id, startsAt: parseDutchDateTime(day(3), "10:00")! });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed" });
  const input = { chefId: chef.id, from: day(2), to: day(4), state: "blocked" };

  const card = await cardOf("chefs.set_availability", input, ctx);
  assert.equal(lineOf(card, "Chef"), chef.fullName);
  assert.ok(lineOf(card, "Blijft ingepland")!.includes(client.companyName));

  const { data, summary } = await ask<{ dagen_veranderd: number; nog_ingepland: { shiftId: string }[] }>("chefs.set_availability", input, ctx);
  assert.deepEqual([data.dagen_veranderd, data.nog_ingepland.map((s) => s.shiftId)], [3, [shift.id]]);
  assert.ok(summary.includes(chef.fullName) && summary.includes(client.companyName), summary);
  const days = await db.select().from(chefAvailability).where(eq(chefAvailability.chefId, chef.id));
  assert.deepEqual(days.map((d) => [d.available, d.source, d.notes]), Array(3).fill([false, "office", null]));
  assert.equal((await db.query.placements.findFirst({ where: (p, { eq: is }) => is(p.id, placement.id) }))!.status, "confirmed");

  const seen = await ask<{ geblokkeerd: { gezet: string }[] }>("chefs.availability", { chefId: chef.id }, ctx);
  assert.deepEqual(seen.data.geblokkeerd.map((d) => d.gezet), Array(3).fill("door het kantoor"));

  await ask("chefs.set_availability", { ...input, state: "free" }, ctx);
  assert.equal((await db.select().from(chefAvailability)).length, 0);
  await nobodyHeard();
});

test("a period that began before today counts from today, on the card and in the answer", async () => {
  const ctx = await actor();
  const client = await makeClient({ companyName: "Hotel Voorbij" });
  const chef = await makeChef();
  const worked = await makeShift({ clientId: client.id, startsAt: parseDutchDateTime(day(-2), "10:00")! });
  await makePlacement({ shiftId: worked.id, chefId: chef.id, status: "confirmed" });
  const input = { chefId: chef.id, from: day(-3), to: day(1), state: "blocked" };
  const card = await cardOf("chefs.set_availability", input, ctx);
  assert.equal(lineOf(card, "Dagen"), periodInWords(day(0), day(1)));
  assert.equal(lineOf(card, "Blijft ingepland"), undefined, "a shift that is over is not planned any more");
  const { data, summary } = await ask<{ dagen_veranderd: number }>("chefs.set_availability", input, ctx);
  assert.equal(data.dagen_veranderd, 2);
  assert.ok(summary.includes(periodInWords(day(0), day(1))) && !summary.includes("Hotel Voorbij"), summary);
});

test("freeing days that were approved time off is said, on the card and in the answer", async () => {
  const ctx = await actor();
  const chef = await makeChef();
  const set = (source: "chef" | "time_off", ...days: number[]) =>
    db.insert(chefAvailability).values(days.map((n) => ({ chefId: chef.id, date: new Date(day(n)), available: false, source })));
  await set("chef", 2);
  await set("time_off", 3, 4, 5);
  const free = (from: number, to: number) => ({ chefId: chef.id, from: day(from), to: day(to), state: "free" });

  assert.equal(lineOf(await cardOf("chefs.set_availability", free(2, 2), ctx), "Nu goedgekeurd vrij"), undefined);
  assert.doesNotMatch((await ask("chefs.set_availability", free(2, 2), ctx)).summary, /goedgekeurd/);

  const off = periodInWords(day(3), day(4));
  assert.equal(lineOf(await cardOf("chefs.set_availability", free(1, 4), ctx), "Nu goedgekeurd vrij"), off);
  assert.ok((await ask("chefs.set_availability", free(1, 4), ctx)).summary.includes(`${off} was goedgekeurd vrij`));
  assert.deepEqual((await setPeriods(chef.id)).map((p) => [p.from, p.to, p.source]), [[day(5), day(5), "time_off"]]);
});

test("days that are over, that do not exist or of nobody are refused in words", async () => {
  const ctx = await actor();
  const chef = await makeChef();
  const gone = await makeChef({ deletedAt: new Date() });
  const at = { chefId: chef.id, from: day(1), to: day(2), state: "blocked" };
  for (const [change, words] of [
    [{ from: day(-9), to: day(-2) }, /al voorbij/],
    [{ from: day(5), to: day(1) }, /laatste kan niet voor de eerste/],
    [{ to: day(500) }, /hooguit een jaar/],
    [{ chefId: gone.id }, /bestaat niet/],
    [{ from: "2027-02-30" }, /./],
  ] as const) {
    assert.match(await refusal("chefs.set_availability", { ...at, ...change }, ctx), words);
  }
  assert.equal((await db.select().from(chefAvailability)).length, 0);
});

/* ----- contacts ---------------------------------------------------------------- */

const FIEN = { role: "finance", name: "Fien Test", email: "fien@test.invalid" };

test("the card of a contact shows the old and the new address, and the model gets neither", async () => {
  const ctx = await actor();
  const client = await makeClient({ email: "main@test.invalid", billingEmail: "bill@test.invalid" });
  const add = { clientId: client.id, ...FIEN };
  let card = await cardOf("clients.save_contact", add, ctx);
  assert.equal(lineOf(card, "Nu"), "niemand");
  assert.equal(lineOf(card, "Facturen en betalingsherinneringen"), "gaat nu naar bill@test.invalid (factuur-e-mail)");
  assert.equal(lineOf(card, "Mail daarna"), "Deze persoon krijgt de mail op fien@test.invalid.");
  assert.match((card as ActionCard).warning!, /staan bedragen: kijk of het adres klopt/);

  const done = await ask("clients.save_contact", add, ctx);
  assert.match(done.summary, /toegevoegd: Fien Test, facturen\. Krijgt nu: .*Facturen en betalingsherinneringen/);
  assert.doesNotMatch(JSON.stringify(done), /@/);

  // Only the address changes: the phone number and title of the contact stay.
  await db.update(clientContacts).set({ phone: "0201234567", title: "Boekhouding" });
  const change = { clientId: client.id, role: "finance", email: "nieuw@test.invalid" };
  card = await cardOf("clients.save_contact", change, ctx);
  assert.equal(lineOf(card, "Nu"), "Fien Test · Boekhouding · fien@test.invalid · 0201234567");
  assert.equal(lineOf(card, "Wordt"), "Fien Test · Boekhouding · nieuw@test.invalid · 0201234567");
  assert.doesNotMatch(JSON.stringify(await ask("clients.save_contact", change, ctx)), /@|0201234567/);
  const [saved, ...more] = await listContacts(client.id);
  assert.deepEqual([more.length, saved!.name, saved!.email, saved!.phone, saved!.title, saved!.receivesNotifications], [
    0, "Fien Test", "nieuw@test.invalid", "0201234567", "Boekhouding", true,
  ]);
  assert.equal(await cardOf("clients.save_contact", change, ctx), "Er verandert niets aan deze contactpersoon.");
  await nobodyHeard();
});

test("the card names another client with the same address, and says when the client switched the mail off", async () => {
  const ctx = await actor();
  const login = await makeUser({ kind: "client", status: "active" });
  const client = await makeClient({ email: "main@test.invalid", userId: login.id });
  const other = await makeClient({ companyName: "Hotel Verderop", email: "groep@test.invalid" });
  const planning = { clientId: client.id, role: "planning", name: "Piet Test" };
  const save = async (email: string) => cardOf("clients.save_contact", { ...planning, email }, ctx);

  assert.equal(lineOf(await save("Groep@test.invalid"), "Dit adres staat ook bij"), `${other.companyName} (zelfde e-mailadres)`);
  for (const email of ["main@test.invalid", "piet@test.invalid"]) {
    assert.equal(lineOf(await save(email), "Dit adres staat ook bij"), undefined, email);
  }
  await db.insert(clientContacts).values({ clientId: other.id, role: "finance", name: "Fien Test", email: "piet@test.invalid" });
  assert.match(lineOf(await save("piet@test.invalid"), "Dit adres staat ook bij")!, /^Hotel Verderop \(een contactpersoon heeft dit/);

  const daarna = async () => lineOf(await save("piet@test.invalid"), "Mail daarna");
  assert.equal(await daarna(), "Deze persoon krijgt de mail op piet@test.invalid.");
  const off = (...events: string[]) => ({ prefs: Object.fromEntries(events.map((event) => [event, false])) });
  await db.insert(notificationPrefs).values({ userId: login.id, ...off("chef_proposed") });
  assert.equal(await daarna(), "Deze persoon krijgt de mail op piet@test.invalid, behalve wat de klant zelf heeft uitgezet.");
  await db.update(notificationPrefs).set(off("chef_proposed", "shift_confirmed", "client_shift_change_requested", "rating_pending"));
  assert.equal(await daarna(), "De klant heeft deze mail zelf uitgezet, dus deze persoon krijgt niets.");
});

test("a contact without a name or a good address is refused, and so is a client who is gone", async () => {
  const ctx = await actor();
  const client = await makeClient();
  const gone = await makeClient({ deletedAt: new Date() });
  assert.match(await refusal("clients.save_contact", { clientId: client.id, role: "finance", email: "fien@test.invalid" }, ctx), /Naam: vul dit veld in/);
  assert.match(await refusal("clients.save_contact", { clientId: client.id, ...FIEN, email: "fien@" }, ctx), /geen e-mailadres/);
  assert.match(await refusal("clients.save_contact", { clientId: gone.id, ...FIEN }, ctx), /bestaat niet/);
  assert.equal((await db.select().from(clientContacts)).length, 0);
});

test("the assistant says who gets which mail at a client, without an address or number", async () => {
  const ctx = await actor();
  const client = await makeClient({ email: "main@test.invalid", billingEmail: "bill@test.invalid" });
  await db.insert(clientContacts).values([
    { clientId: client.id, role: "finance", name: "Fien Test", email: "fien@test.invalid", phone: "0201234567" },
    { clientId: client.id, role: "planning", name: "Piet Test", email: "piet@test.invalid", receivesNotifications: false },
  ]);
  type One = { contactpersonen: { voor: string; naam: string; krijgt: string[]; mail?: string }[]; mails: { mail: string; gaat_naar: string }[] };
  const one = await ask<One>("clients.contacts", { clientId: client.id }, ctx);
  assert.deepEqual(one.data.contactpersonen.map((c) => [c.voor, c.naam, c.krijgt.length > 0, c.mail]), [
    ["Voor de planning", "Piet Test", false, "staat uit"],
    ["Facturen", "Fien Test", true, undefined],
  ]);
  assert.equal(one.data.mails.find((m) => m.mail.startsWith("Facturen"))!.gaat_naar, "contactpersoon voor facturen");
  assert.equal(one.data.mails.find((m) => m.mail.startsWith("Bevestiging"))!.gaat_naar, "hoofdadres");
  const all = await ask("clients.contacts", {}, ctx);
  assert.match(all.summary, new RegExp(`^2 contactpersonen\\. Bij ${client.companyName} gaan de facturen naar een contactpersoon`));
  assert.doesNotMatch(JSON.stringify([one, all]), /@|0201234567/);
});

/* ----- asking for what is missing -------------------------------------------------- */

test("the card for missing details names who is asked and who is skipped", async () => {
  const ctx = await actor();
  const login = async () => (await makeUser({ kind: "chef", status: "active" })).id;
  const asked = await makeChef({ status: "active", userId: await login() });
  const noLogin = await makeChef({ status: "active" });
  const card = (await cardOf("onboarding.request_missing", {}, ctx)) as ActionCard;
  assert.deepEqual(card.lines.map((line) => line.label), [asked.fullName]);
  assert.deepEqual(card.recipients, [`${asked.fullName} <${asked.email}>`]);
  assert.equal(card.warning, `Kan nog niet inloggen en krijgt niets: ${noLogin.fullName}.`);
  assert.equal(
    await cardOf("onboarding.request_missing", { chefId: noLogin.id }, ctx),
    `${noLogin.fullName} kan nog niet inloggen. Nodig deze chef eerst uit.`,
  );
  await db.update(chefs).set({ userId: null });
  assert.match((await cardOf("onboarding.request_missing", {}, ctx)) as string, /Kunnen nog niet inloggen en krijgen niets: .*Nodig hen eerst uit/);
});

/* ----- who could it already be ------------------------------------------------------ */

test("a name with dots or spaces between the letters is the same name", async () => {
  const all = new Set(["clients.read", "clients.write", "chefs.read", "chefs.write"]);
  const nh = await makeClient({ companyName: "N.H. Hotel" });
  const chef = await makeChef({ fullName: "J.P. de Vries" });
  await makeClient({ companyName: "NX Hotel" });
  for (const name of ["NH Hotel", "N H Hotel", "n.h.hotel", "Hotel N. H."]) {
    assert.deepEqual((await findSame("client", { name }, all)).map((match) => match.id), [nh.id], name);
  }
  for (const name of ["JP de Vries", "J P de Vries", "de Vries, J.P."]) {
    assert.deepEqual((await findSame("chef", { name }, all)).map((match) => match.id), [chef.id], name);
  }
  assert.deepEqual(await findSame("chef", { name: "K.P. de Vries" }, all), []);
});

test("when more names look like it than are shown, that is said with how many", async () => {
  const ctx = await actor();
  for (let i = 0; i < 5; i++) await makeClient({ companyName: `Restaurant Wilgenhof ${"ABCDE"[i]}` });
  const input = { companyName: "Wilgenhof" };
  assert.doesNotMatch(await refusal("clients.create", input, ctx), /hier niet/);
  await makeClient({ companyName: "Restaurant Wilgenhof F" });
  assert.match(await refusal("clients.create", input, ctx), /Er lijkt nog 1 naam op die hier niet staat: zoek ook in de lijst met klanten\./);
  await makeClient({ companyName: "Restaurant Wilgenhof G" });
  assert.match(await refusal("clients.create", input, ctx), /Er lijken nog 2 namen op die hier niet staan/);
});
