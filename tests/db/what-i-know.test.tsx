/** "Wat ik weet" and "Afspraken van kantoor": who sees and writes what, and what somebody reads before it counts. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { answerProposal } from "@/app/(admin)/admin/assistant/geheugen/actions";
import WhatIKnowPage from "@/app/(admin)/admin/assistant/geheugen/page";
import AssistantPage from "@/app/(admin)/admin/assistant/page";
import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import { saveOfficeFact, withdrawOfficeFact } from "@/components/dashboard/people-actions";
import { db } from "@/lib/db/client";
import { aiFacts, auditLog, chefs, placements } from "@/lib/db/schema";
import { listFacts, MAX_PREFERENCES, proposeFacts, saveFact, type By } from "@/lib/domain/facts";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, revalidated } from "../_support/preload";
import { formOn } from "./_browser-form";
import { show, words } from "./_chef-portal";
import { actor, refusal } from "./_tools";

useDatabase();

const RIGHTS = { owner: new Set<string>(ROLE_GRANTS.owner), planner: new Set<string>(ROLE_GRANTS.planner) };
const byOf = (user: { id: string }, role: "owner" | "planner" = "owner"): By => ({ userId: user.id, rights: RIGHTS[role] });
const colleague = async (name: string, role: "owner" | "planner" = "owner") => byOf(await makeUser({ name, status: "active" }), role);

type Page = typeof ChefPage | typeof ClientPage;
const htmlOf = async (Page: Page, id: string) =>
  show(await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }), "/admin/business");
const knownHtml = async () => show(await WhatIKnowPage(), "/admin/assistant/geheugen");
/** The part of a page under this heading. */
const under = (html: string, title: string) => words(html.split("<section").find((part) => part.includes(`>${title}</h2>`)) ?? "");

/** The form with this button, in the piece of the page that has `near`, filled in and changed by the person. */
function filledIn(html: string, button: string, typed: Record<string, string> = {}, near = ""): FormData {
  const piece = near ? html.split("<li").find((li) => li.includes(near))! : html;
  const form = piece.match(/<form.*?<\/form>/gs)!.find((f) => words(f).includes(button));
  assert.ok(form, `no form with "${button}"`);
  const data = formOn(form);
  for (const [name, value] of Object.entries(typed)) data.set(name, value);
  return data;
}
type Press = (previous: string | null, data: FormData) => Promise<string | null>;
/** Press, read what has to be read first, and press again. Gives what there was to read. */
async function pressTwice(press: Press, data: FormData): Promise<string> {
  const first = await press(null, data);
  assert.ok(first, "there is something to read first");
  assert.equal(await press(first, data), null);
  return first;
}
const statements = async (reader: By, filter = {}) => (await listFacts(filter, reader)).map((f) => f.statement);
const hotels = async () => ({
  chef: await makeChef({ fullName: "Kok Een" }),
  client: await makeClient({ companyName: "Hotel Zon" }),
});

/* ----- one list, wherever it was written ---------------------------------------- */

test("a rule made on the page of the client stands on the page of the chef and on Wat ik weet, with who and until when", async () => {
  const { chef, client } = await hotels();
  const me = await signIn({ role: "owner", user: { name: "Anna" } });
  const form = filledIn(await htmlOf(ClientPage, client.id), "Leg vast", { effect: "block", other: chef.id, text: "Te laat, drie keer", until: "2030-05-03" });
  assert.equal(await saveOfficeFact(null, form), null);
  assert.deepEqual(revalidated, [`/admin/business/clients/${client.id}`]);

  const line = (about: string) => new RegExp(`${about} ?: Niet meer bij deze klant Te laat, drie keer Anna, \\d+ \\w+ \\d{4} · geldt tot en met 3 mei 2030`);
  assert.match(under(await htmlOf(ClientPage, client.id), "Afspraken van kantoor"), line("Kok Een"));
  assert.match(under(await htmlOf(ChefPage, chef.id), "Afspraken van kantoor"), line("Hotel Zon"));
  assert.match(under(await knownHtml(), "Vaste regels"), line("Kok Een bij Hotel Zon"));

  // The assistant writes with the same function.
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "boost" }, { ...byOf(me), source: "chat" });
  for (const text of [under(await htmlOf(ChefPage, chef.id), "Afspraken van kantoor"), under(await htmlOf(ClientPage, client.id), "Afspraken van kantoor")]) {
    assert.match(text, / ?: Graag bij deze klant Anna/);
    assert.doesNotMatch(text, /drie keer/);
  }
});

test("a planner makes a rule on the page of the chef, and sees nothing of the owner alone or of a client", async () => {
  const { chef, client } = await hotels();
  const owner = await colleague("Olga");
  await saveFact({ text: "Bel mij nooit voor tien uur" }, owner);
  await saveFact({ text: "Betaalt altijd te laat", clientId: client.id }, owner);
  await saveFact({ text: "Kwam hier vaker te laat", clientId: client.id, chefId: chef.id }, owner);
  await saveFact({ text: "Heeft een eigen auto", chefId: chef.id }, owner);
  const planner = await signIn({ role: "planner", user: { name: "Piet" } });

  const html = await htmlOf(ChefPage, chef.id);
  assert.match(words(html), /Heeft een eigen auto Olga/);
  assert.doesNotMatch(words(html), /voor tien uur|te laat/);
  assert.equal(await saveOfficeFact(null, filledIn(html, "Leg vast", { effect: "penalty", other: client.id })), null);
  assert.match(under(await htmlOf(ChefPage, chef.id), "Afspraken van kantoor"), /Hotel Zon ?: Liever niet bij deze klant Piet, /);

  await redirectOf(WhatIKnowPage());
  assert.equal((await listFacts({ clientId: client.id, kind: "rule" }, owner))[0]!.saidBy, planner.name);
});

test("the page of the client is for who may change a client, whatever a form says", async () => {
  const { chef, client } = await hotels();
  await signIn({ role: "planner" });
  const form = new FormData();
  for (const [name, value] of Object.entries({ page: "client", id: client.id, other: chef.id, effect: "block" })) form.set(name, value);
  await assert.rejects(saveOfficeFact(null, form));
  form.set("page", "mine");
  await assert.rejects(saveOfficeFact(null, form));
  assert.equal(await db.$count(aiFacts), 0);
});

test("a planner cannot write another client into a remark about a chef", async () => {
  const { chef, client } = await hotels();
  const planner = await colleague("Piet", "planner");
  const about = { chefId: chef.id };
  const refused = await saveFact({ ...about, text: "Had ruzie bij hotel zon" }, planner);
  assert.ok(!refused.ok && /naam van een andere klant/.test(refused.error));
  assert.ok((await saveFact({ ...about, text: "Had ruzie bij hotel zon" }, await colleague("Olga"))).ok);
  // The client of the rule itself may be in the reason.
  assert.ok((await saveFact({ ...about, clientId: client.id, effect: "block", text: "Wil niet meer naar Hotel Zon" }, planner)).ok);
});

/* ----- read this first -------------------------------------------------------------- */

test("shifts that already stand are read before a rule is saved, and they stay", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime("2026-12-23", "12:00")! });
  const { chef, client } = await hotels();
  const [startsAt, endsAt] = [parseDutchDateTime("2027-01-09", "17:00")!, parseDutchDateTime("2027-01-09", "23:00")!];
  const shift = await makeShift({ clientId: client.id, startsAt, endsAt });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed" });
  await signIn({ role: "planner" });
  const form = filledIn(await htmlOf(ChefPage, chef.id), "Leg vast", { effect: "block", other: client.id });

  const first = await saveOfficeFact(null, form);
  assert.match(first!, /^Staat nu nog gepland: za 9 januari 2027, 17:00 tot 23:00 \(bevestigd\)\. Dat blijft staan, en niemand krijgt hiervan bericht\..*nog een keer op "Leg vast"/);
  assert.equal(await db.$count(aiFacts), 0, "the first press saves nothing");
  form.set("effect", "penalty");
  assert.equal(await saveOfficeFact("Iets anders dat er stond", form), first, "another answer than this one is no yes");
  assert.equal(await saveOfficeFact(first, form), null);

  assert.match(under(await htmlOf(ChefPage, chef.id), "Afspraken van kantoor"), /geldt tot en met 23 juni 2027 Staat nu nog gepland: za 9 januari 2027, 17:00 tot 23:00 \(bevestigd\)/);
  assert.equal((await db.select().from(placements).where(eq(placements.id, placement.id)))[0]!.status, "confirmed");
});

test("the rule of a colleague that goes is named first, and does not come back when the new one goes", async () => {
  const { chef, client } = await hotels();
  const about = { chefId: chef.id, clientId: client.id };
  await saveFact({ ...about, effect: "block", text: "Ruzie in de keuken" }, await colleague("Bob"));
  const me = byOf(await signIn({ role: "owner", user: { name: "Anna" } }));
  const form = filledIn(await htmlOf(ChefPage, chef.id), "Leg vast", { effect: "boost", other: client.id });
  assert.match(await pressTwice(saveOfficeFact, form), /^Dit komt in de plaats van "Ruzie in de keuken" \(Bob, \d+ \w+ \d{4}\)\./);

  const html = await htmlOf(ChefPage, chef.id);
  assert.match(under(html, "Afspraken van kantoor"), /Een afspraak van ervoor komt niet vanzelf terug/);
  assert.equal(await withdrawOfficeFact(null, filledIn(html, "Ja, haal weg", {}, "Graag bij deze klant")), null);
  assert.deepEqual(await listFacts(about, me), []);
  assert.match(under(await htmlOf(ChefPage, chef.id), "Afspraken van kantoor"), /Er is nog niets afgesproken/);
});

test("what stands there already is said, also when it stands there as a rule", async () => {
  const { chef, client } = await hotels();
  await signIn({ role: "owner" });
  const html = await htmlOf(ChefPage, chef.id);
  const press = (typed: Record<string, string>) => saveOfficeFact(null, filledIn(html, "Leg vast", typed));
  assert.equal(await press({ effect: "block", other: client.id, text: "Ruzie in de keuken" }), null);
  assert.equal(await press({ effect: "block", other: client.id, text: "Ruzie in de keuken" }), "Dit stond er al. De termijn begint opnieuw.");
  assert.equal(await press({ effect: "fact", other: client.id, text: "Ruzie in de keuken" }), "Dit staat er al, als vaste regel.");
  assert.equal(await press({ effect: "", other: client.id }), "Kies eerst wat er geldt.");
  assert.equal(await press({ effect: "block" }), "Een vaste regel gaat over één chef bij één klant. Kies ze allebei.");
  assert.match((await press({ effect: "fact", text: "Is vaak ziek" }))!, /gezondheid/);
});

/* ----- changing and taking away ------------------------------------------------------ */

test("other words take the place of the old ones, and the form does not say whom it is about", async () => {
  const { chef } = await hotels();
  const other = await makeChef({ fullName: "Kok Twee" });
  const me = byOf(await signIn({ role: "owner" }));
  await saveFact({ chefId: chef.id, text: "Heeft een eigen auto" }, me);
  const html = await htmlOf(ChefPage, chef.id);
  const form = filledIn(html, "Bewaar", { text: "Heeft een eigen bus", id: other.id, other: other.id }, "eigen auto");
  assert.equal(await saveOfficeFact(null, form), null);
  assert.deepEqual(await statements(me, { chefId: chef.id }), ["Heeft een eigen bus"]);
  assert.deepEqual(await statements(me, { chefId: other.id }), []);
  assert.match((await saveOfficeFact(null, form))!, /Dit staat er niet \(meer\)/, "the old line is gone");
});

test("a rule changed into another one keeps its chef and client, and is one rule", async () => {
  const { chef, client } = await hotels();
  const me = byOf(await signIn({ role: "owner" }));
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "boost", text: "Kent de keuken" }, me);
  const form = filledIn(await knownHtml(), "Bewaar", { effect: "block", text: "" }, "Kent de keuken");
  assert.equal(await saveOfficeFact(null, form), null);
  const rules = await listFacts({}, me);
  assert.deepEqual(rules.map((r) => [r.effect, r.statement, r.chef!.id, r.client!.id]), [["block", "Niet meer bij deze klant", chef.id, client.id]]);
});

test("after its last day a line is asked about, and one press lets it count again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime("2026-12-23", "12:00")! });
  const { chef, client } = await hotels();
  const me = byOf(await signIn({ role: "owner" }));
  await saveFact({ chefId: chef.id, text: "Heeft een eigen auto" }, me);
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "block" }, me);
  assert.doesNotMatch(words(await htmlOf(ChefPage, chef.id)), /Klopt nog/);

  t.mock.timers.setTime(parseDutchDateTime("2028-01-10", "12:00")!.getTime());
  const html = await htmlOf(ChefPage, chef.id);
  const text = under(html, "Afspraken van kantoor");
  assert.match(text, /geen einddatum Dit staat er al een jaar\. Klopt het nog\?/);
  assert.match(text, /gold tot en met 23 juni 2027 Geldt dit nog\?/);
  assert.equal(await saveOfficeFact(null, filledIn(html, "Klopt nog", {}, "eigen auto")), null);
  assert.equal(await saveOfficeFact(null, filledIn(html, "Klopt nog", {}, "Niet meer bij deze klant")), null);

  const now = under(await htmlOf(ChefPage, chef.id), "Afspraken van kantoor");
  assert.doesNotMatch(now, /Klopt nog/);
  assert.match(now, /Heeft een eigen auto [^·]+ · geldt tot en met 10 juli 2028/);
  assert.equal((await listFacts({ chefId: chef.id }, me)).length, 2);
});

/* ----- the page of one person ----------------------------------------------------------- */

test("Wat ik weet shows four lists with the assistant off, and never what a colleague wants for himself", async () => {
  const { chef, client } = await hotels();
  const bob = await colleague("Bob");
  await saveFact({ text: "Schrijf mij in het Engels" }, bob);
  await saveFact({ text: "Wil altijd twee koks", clientId: client.id }, bob);
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "penalty" }, bob);
  const me = byOf(await signIn({ role: "owner" }));
  await saveFact({ text: "Rond bedragen af" }, me);
  assert.notEqual(env.AI_ENABLED, "true");

  const html = await knownHtml();
  assert.match(under(html, "Voorstellen"), /Er wacht niets op je/);
  assert.match(under(html, "Vaste regels"), /Kok Een bij Hotel Zon ?: Liever niet bij deze klant Bob/);
  assert.match(under(html, "Over chefs en klanten"), /houdt hier niet vanzelf rekening mee\. Hotel Zon Wil altijd twee koks Bob/);
  assert.match(under(html, "Alleen voor mij"), /Rond bedragen af/);
  assert.doesNotMatch(words(html), /in het Engels/);
  // Nor through a form with the number of that line.
  const [his] = await listFacts({ kind: "preference" }, bob);
  const form = filledIn(html, "Ja, haal weg", { fact: his!.id }, "Rond bedragen af");
  assert.match((await withdrawOfficeFact(null, form))!, /staat er niet/);
  assert.match((await saveOfficeFact(null, form))!, /staat er niet/);
  assert.equal((await listFacts({ kind: "preference" }, bob)).length, 1);
});

const owner = () => signIn({ role: "owner", user: { name: "Anna" } });

test("a proposal without a name is tied to a chef and client by the person, and counts from the yes", async () => {
  const { chef, client } = await hotels();
  const me = byOf(await owner());
  assert.equal(await proposeFacts([{ text: "Die twee gaan niet samen" }], me.userId), 1);
  assert.match(words(await show(await AssistantPage(), "/admin/assistant")), /Wat ik weet · 1 voorstel wacht op je antwoord/);
  const html = await knownHtml();
  assert.match(under(html, "Voorstellen"), /Klopt dit\? Die twee gaan niet samen nog niet gekoppeld aan een chef of klant/);
  assert.deepEqual(await listFacts({}, me), []);

  const press = (typed: Record<string, string>) => answerProposal(null, filledIn(html, "Ja, onthoud", typed));
  assert.equal(await press({ effect: "block", chefId: chef.id }), "Een vaste regel gaat over één chef bij één klant. Kies ze allebei.");
  assert.equal(await press({ effect: "block", chefId: chef.id, clientId: client.id }), null);
  assert.deepEqual((await listFacts({}, me)).map((f) => [f.kind, f.effect, f.statement]), [["rule", "block", "Die twee gaan niet samen"]]);
  assert.match(under(await knownHtml(), "Voorstellen"), /Er wacht niets op je/);
  assert.doesNotMatch(words(await show(await AssistantPage(), "/admin/assistant")), /wacht op je antwoord/);
});

test("a proposed rule tells about the shifts that stand before it counts", async () => {
  const { chef, client } = await hotels();
  const me = byOf(await owner());
  const startsAt = new Date(Date.now() + 48 * 3600_000);
  const shift = await makeShift({ clientId: client.id, startsAt, endsAt: new Date(startsAt.getTime() + 6 * 3600_000) });
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed" });
  await proposeFacts([{ text: "Kok Een niet meer naar Hotel Zon", chefId: chef.id, clientId: client.id, effect: "block" }], me.userId);
  const html = await knownHtml();
  assert.match(under(html, "Voorstellen"), /Kok Een bij Hotel Zon · vaste regel: niet meer bij deze klant/);
  const first = await answerProposal(null, filledIn(html, "Ja, onthoud"));
  assert.match(first!, /^Staat nu nog gepland: .*nog een keer op "Ja, onthoud"/);
  assert.deepEqual(await listFacts({}, me), []);
  assert.equal(await answerProposal(first, filledIn(html, "Ja, onthoud")), null);
  assert.equal((await listFacts({}, me)).length, 1);
});

test("a no takes the proposal away, and nobody answers one of a colleague", async () => {
  const bob = await colleague("Bob");
  const me = await owner();
  await proposeFacts([{ text: "Rond bedragen af" }], me.id);
  const html = await knownHtml();
  await db.update(aiFacts).set({ personalTo: bob.userId });
  assert.doesNotMatch(words(await knownHtml()), /Rond bedragen af/);
  for (const button of ["Ja, onthoud", "Nee"]) assert.match((await answerProposal(null, filledIn(html, button, {})))!, /al beantwoord/);
  await db.update(aiFacts).set({ personalTo: me.id });
  assert.equal(await answerProposal(null, filledIn(html, "Nee", {})), null);
  assert.match(under(await knownHtml(), "Voorstellen"), /Er wacht niets op je/);
  assert.deepEqual((await db.select().from(aiFacts)).map((f) => f.status), ["dismissed"]);
});

test("whoever looks along reads nothing private and answers nothing", async (t) => {
  const { chef, client } = await hotels();
  const me = await owner();
  await proposeFacts([{ text: "Ik ga in mei verhuizen" }], me.id);
  await saveFact({ text: "Rond bedragen af" }, byOf(me));
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "boost" }, byOf(me));
  const html = await knownHtml();

  const admin = await makeUser({ status: "active" });
  cookieJar.set("cs_impersonate_target", me.id);
  cookieJar.set("cs_impersonate_actor", admin.id);
  t.after(() => cookieJar.clear());
  login.session = { expires: "2099-01-01T00:00:00Z", user: { id: admin.id, email: admin.email, name: admin.name, kind: "internal", roles: ["super_admin"], hasPassword: true, totpEnabled: true } };
  const seen = await knownHtml();
  for (const title of ["Voorstellen", "Alleen voor mij"]) assert.match(under(seen, title), /Dit is privé\. Je ziet het niet terwijl je meekijkt\./);
  assert.match(under(seen, "Vaste regels"), /Kok Een bij Hotel Zon/);
  assert.doesNotMatch(words(seen), /verhuizen|bedragen/);
  assert.doesNotMatch(words(await show(await AssistantPage(), "/admin/assistant")), /voorstel wacht/);

  const before = await db.select().from(aiFacts);
  const no = /niet terwijl je met iemand meekijkt/;
  assert.match((await answerProposal(null, filledIn(html, "Ja, onthoud")))!, no);
  assert.match((await answerProposal(null, filledIn(html, "Nee", {}, "verhuizen")))!, no);
  assert.match((await saveOfficeFact(null, filledIn(html, "Bewaar", {}, "Een afspraak van ervoor")))!, no);
  assert.match((await withdrawOfficeFact(null, filledIn(html, "Ja, haal weg", {}, "Een afspraak van ervoor")))!, no);
  assert.deepEqual(await db.select().from(aiFacts), before);
});

test("the log says that something was agreed and by whom, never what", async () => {
  const { chef, client } = await hotels();
  const me = await owner();
  await saveOfficeFact(null, filledIn(await htmlOf(ChefPage, chef.id), "Leg vast", { effect: "block", other: client.id, text: "Heel bijzondere woorden" }));
  const log = await db.select().from(auditLog).where(eq(auditLog.action, "facts.saved"));
  assert.deepEqual(log.map((l) => l.userId), [me.id]);
  assert.doesNotMatch(JSON.stringify(log), /bijzondere/);
});

test("the assistant does not remember either what the office may not write down", async () => {
  const ctx = await actor();
  assert.match(await refusal("memory.remember", { text: "Kok Een is zwanger" }, ctx), /hoort niet in een dossier/);
  assert.match(await refusal("memory.remember", { text: "Stuur nooit vrouwen naar Hotel Zon" }, ctx), /mag niet kiezen op geslacht/);
});

test("a planner may name the client of the rule itself, also when the name of another one is in it or the same", async () => {
  const chefId = (await makeChef()).id;
  const [zon, noord] = [await makeClient({ companyName: "Hotel Zon" }), await makeClient({ companyName: "Hotel Zon Noord" })];
  await makeClient({ companyName: "Hotel Zon" });
  const planner = await colleague("Piet", "planner");
  const rule = async (clientId: string, text: string) => (await saveFact({ chefId, clientId, effect: "block", text }, planner)).ok;
  assert.ok(await rule(zon.id, "Wil niet meer naar Hotel Zon"));
  assert.ok(await rule(noord.id, "Wil niet meer naar Hotel Zon Noord"));
  assert.equal(await rule(zon.id, "Had ruzie bij Hotel Zon Noord"), false);
  assert.equal(await rule(noord.id, "Hotel Zon Noord hoorde het van Hotel Zon"), false);
});

test("somebody whose own list is full can still change a line, and the old one is on record as replaced", async () => {
  const me = byOf(await owner());
  await db.insert(aiFacts).values(
    Array.from({ length: MAX_PREFERENCES }, (_, i) => ({
      kind: "preference" as const, status: "active" as const, statement: `Wens ${i}`, statementNorm: `wens ${i}`,
      personalTo: me.userId, source: "chat" as const, saidBy: me.userId, decidedAt: new Date(),
    })),
  );
  const change = (near: string, text: string, html: string) => saveOfficeFact(null, filledIn(html, "Bewaar", { text }, near));
  const html = await knownHtml();
  assert.equal(await change("Wens 7<", "Rond bedragen af", html), null);
  const mine = await statements(me);
  assert.equal(mine.length, MAX_PREFERENCES);
  assert.ok(mine.includes("Rond bedragen af") && !mine.includes("Wens 7"));
  const [old] = await db.select().from(aiFacts).where(eq(aiFacts.statement, "Wens 7"));
  assert.equal(old!.status, "replaced");
  // The same words as another line: then there is one.
  assert.equal(await change("Wens 8<", "Wens 9", html), null);
  assert.equal((await statements(me)).length, MAX_PREFERENCES - 1);
});

test("a yes with words that may not be remembered saves nothing, and the question stays", async () => {
  const { chef } = await hotels();
  const me = byOf(await owner());
  await proposeFacts([{ text: "Belt altijd terug", chefId: chef.id }], me.userId);
  const html = await knownHtml();
  for (const [text, why] of [["Is vaak ziek", /gezondheid/], ["Stuur liever een jonge kok", /leeftijd/]] as const) {
    assert.match((await answerProposal(null, filledIn(html, "Ja, onthoud", { text })))!, why);
  }
  assert.deepEqual((await db.select().from(aiFacts)).map((f) => [f.status, f.statement]), [["proposed", "Belt altijd terug"]]);
});

test("a proposal about a chef who was removed meanwhile is not shown, not counted and not saved", async () => {
  const { chef } = await hotels();
  const me = byOf(await owner());
  await proposeFacts([{ text: "Belt altijd terug", chefId: chef.id }], me.userId);
  const html = await knownHtml();
  await db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, chef.id));
  assert.match(under(await knownHtml(), "Voorstellen"), /Er wacht niets op je/);
  assert.doesNotMatch(words(await show(await AssistantPage(), "/admin/assistant")), /wacht op je antwoord/);
  assert.match((await answerProposal(null, filledIn(html, "Ja, onthoud")))!, /chef bestaat niet/);
  assert.deepEqual((await db.select().from(aiFacts)).map((f) => f.status), ["proposed"]);
});
