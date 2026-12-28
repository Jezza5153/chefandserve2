/**
 * What the assistant remembers: a rule for one chef at one client waits for a yes, the rest runs at
 * once, and all of it can be undone. A wish goes along with the questions of that person only.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { factInWords } from "@/lib/ai/read-model/facts-in-words";
import { db } from "@/lib/db/client";
import { aiFacts, officeReminders, userRoles } from "@/lib/db/schema";
import { listFacts, officeRules, saveFact, type By, type FactInput } from "@/lib/domain/facts";
import { addReminder, finishReminder, postponeReminder } from "@/lib/domain/office-reminders";
import { formatDutchDay } from "@/lib/dutch-time";
import { CATALOG, ROLE_GRANTS } from "@/lib/rbac/catalog";

import { calls, newConversation, says, type Block } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makeUser, signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";
import { assistantOn, decide, send, undo, wishes } from "./_assistant";
import { actor, ask, refusal, tools } from "./_tools";

useDatabase();

const remember = (input: FactInput) => calls("memory__remember", input as Record<string, unknown>);
const all = new Set(CATALOG.map((p) => p.key));
const colleague = async (name = "Collega Twee"): Promise<By> => ({ userId: (await makeUser({ name })).id, rights: all });
const stands = () => db.select().from(aiFacts).where(eq(aiFacts.status, "active"));
const rule = async (chefId: string, clientId: string) => (await officeRules(db, [chefId], [clientId], new Date()))[0]?.effect;
const pair = async () => ({
  chef: await makeChef({ fullName: "Chef Een" }),
  client: await makeClient({ companyName: "Hotel Noord" }),
});
/** The button under what was just done. */
const button = ({ messages }: Awaited<ReturnType<typeof send>>) => messages!.findLast((m) => m.undo)!.undo!.id;
/** What the model got in front of the last question. */
const about = (body: { messages: { content: unknown }[] }) => String((body.messages.at(-1)!.content as Block[]).at(-2)?.text);

/** Somebody asks for the rule, and the card is on the screen. */
async function askedFor(t: TestContext, input: FactInput) {
  assistantOn(t, [remember(input), says("Dat staat vast.")]);
  const owner = await signIn({ role: "owner", user: { name: "Eigenaar Een" } });
  const reply = await send({ text: "Niet meer daarheen" });
  return { owner, reply, card: reply.actions?.[0] };
}

/* ----- a rule --------------------------------------------------------------- */

test("a rule waits for a yes, and the card says what it does and what already stands", async (t) => {
  const { chef, client, shift } = await makeJob();
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "penalty", text: "Kwam twee keer te laat" }, await colleague());
  const { card, owner } = await askedFor(t, { chefId: chef.id, clientId: client.id, effect: "block", text: "Ruzie over de werktijden" });

  assert.equal(await rule(chef.id, client.id), "penalty", "nothing happens before the yes");
  assert.equal(card!.card.title, `Vastleggen: ${chef.fullName} niet meer bij ${client.companyName}`);
  const lines = Object.fromEntries(card!.card.lines.map(({ label, value }) => [label, value]));
  assert.match(lines["Geldt voor"]!, /voorstellen, bevestigen/);
  assert.match(lines["Tot en met"]!, /^geen einddatum, controle in \w+ \d{4}$/);
  assert.match(lines["Vervangt"]!, /^"Kwam twee keer te laat" \(Collega Twee, /);
  assert.ok(lines["Staat nu nog gepland"]!.includes(formatDutchDay(shift.startsAt, { day: "numeric", month: "long" })));
  assert.equal(card!.card.text, "Ruzie over de werktijden");
  assert.match(card!.card.warning!, /Niemand krijgt hiervan bericht\. Wat al gepland staat, blijft staan\./);
  assert.deepEqual([card!.card.undo, card!.card.recipients], [{ can: true }, []]);

  const done = await decide(card!.id, "approve");
  assert.equal(await rule(chef.id, client.id), "block");
  const [row] = await stands();
  assert.deepEqual([row!.saidBy, row!.source], [owner.id, "chat"]);
  assert.match(done.messages!.at(-2)!.content, /^Vastgelegd: .+ niet meer bij .+\. Er staat nog gepland: .+ Dat blijft staan\.$/);

  // One click, and the rule of the colleague stands again.
  assert.equal((await undo(button(done))).outcome, `Ongedaan gemaakt: de vaste regel voor ${chef.fullName} bij ${client.companyName}.`);
  assert.equal(await rule(chef.id, client.id), "penalty");
});

test("a cancelled card leaves no rule", async (t) => {
  const { chef, client } = await pair();
  const { card } = await askedFor(t, { chefId: chef.id, clientId: client.id, effect: "block", text: "Past niet" });
  await decide(card!.id, "cancel");
  assert.deepEqual(await db.select().from(aiFacts), []);
});

test("what cannot be a rule gets no card, and the model hears why", async () => {
  const { chef, client } = await pair();
  const office = await actor();
  const both = { chefId: chef.id, clientId: client.id, effect: "block" };
  assert.match(await refusal("memory.remember", { text: "Past niet", chefId: chef.id, effect: "block" }, office), /Kies ze allebei/);
  assert.match(await refusal("memory.remember", { ...both, text: "Is vaak ziek" }, office), /gezondheid/);
  assert.match(await refusal("memory.remember", { ...both, text: "Past niet", chefId: "Chef Een" }, office), /bestaat niet/);
  assert.match(await refusal("memory.remember", { ...both, text: "Past niet", until: "2020-01-01" }, office), /al voorbij/);
  const planner = { ...office, actor: { ...office.actor, effectivePerms: new Set(ROLE_GRANTS.planner) } };
  assert.match(await refusal("memory.remember", { text: "Wil twee koks", clientId: client.id }, planner), /niets vastleggen over een klant/);
  assert.deepEqual(await db.select().from(aiFacts), []);
  await ask("memory.remember", { ...both, text: "Past niet" }, planner);
  assert.equal(await rule(chef.id, client.id), "block");
});

/* ----- a wish, and a fact for the office -------------------------------------- */

test("a wish is kept at once, for the questions of that person alone", async (t) => {
  const { requests } = assistantOn(t, [remember({ text: "Ik wil korte antwoorden" }), says("Doe ik."), says("Dag."), says("Dag."), newConversation, says("Dag.")]);
  const { id } = await signIn({ role: "owner" });
  const reply = await send({ text: "Voortaan kort graag" });
  assert.deepEqual(reply.actions, []);
  assert.deepEqual(await wishes(id), ["Ik wil korte antwoorden"]);
  await send({ text: "Dag" });
  assert.ok(about(requests.at(-1)!.body).endsWith("Onthouden:\n- Ik wil korte antwoorden"));

  assert.equal((await undo(button(reply))).outcome, "Ongedaan gemaakt: wat ik voor jou onthield.");
  assert.deepEqual(await wishes(id), []);
  await send({ text: "Dag" });
  assert.ok(about(requests.at(-1)!.body).endsWith("Onthouden:\n- niets"));

  await saveFact({ text: "Ik wil korte antwoorden" }, { userId: id, rights: new Set() });
  const [role] = await db.select().from(userRoles);
  const second = await makeUser({ name: "Eigenaar Twee", status: "active" });
  await db.insert(userRoles).values({ userId: second.id, roleId: role!.roleId });
  Object.assign((login.session as { user: object }).user, { id: second.id });
  await send({ text: "Dag" });
  assert.ok(!JSON.stringify(requests.at(-1)!.body.messages).includes("korte antwoorden"));
});

test("a fact is for the whole office: it stands in the file, in the list and next to the chefs for a shift", async () => {
  const { chef, client, shift } = await makeJob();
  const office = await actor();
  const { summary, data } = await ask<{ id: string }>("memory.remember", { clientId: client.id, text: "Wil altijd twee koks" }, office);
  assert.equal(summary, `Onthouden, over ${client.companyName}: "Wil altijd twee koks". Het programma houdt hier niet vanzelf rekening mee.`);
  await saveFact({ text: "Werkt graag vroeg", chefId: chef.id }, await colleague());
  await saveFact({ text: "Leest graag eerst de cijfers" }, await colleague("Collega Drie"));

  const file = await ask<{ afspraken: string[] }>("clients.dossier", { clientId: client.id }, office);
  assert.match(file.data.afspraken.join(), new RegExp(`^${client.companyName}: Wil altijd twee koks \\(`));
  assert.match(file.summary, /^Kantoor legde één afspraak vast over /);
  const known = await ask<{ onthouden: { id: string; soort: string; wat: string }[] }>("memory.list", {}, office);
  assert.deepEqual(known.data.onthouden.map((one) => one.soort), ["feit voor kantoor", "feit voor kantoor"], "the wish of a colleague is not there");
  assert.equal(known.data.onthouden.find((one) => one.wat.includes("twee koks"))!.id, data.id);
  assert.equal((await ask<{ onthouden: object[] }>("memory.list", { chefId: chef.id }, office)).data.onthouden.length, 1);

  const helper = await makeChef({ status: "active", vakniveau: shift.roleNeeded as never });
  await saveFact({ text: "Rijdt zelf", chefId: helper.id }, await colleague("Collega Vier"));
  const advice = await ask<{ afsprakenOverDezeKlant?: number; matches: { chefId: string; afspraken?: number }[] }>("shifts.suggest_chefs", { shiftId: shift.id, limit: 10 }, office);
  assert.equal(advice.data.afsprakenOverDezeKlant, 1);
  assert.equal(advice.data.matches.find((m) => m.chefId === helper.id)?.afspraken, 1);
  assert.ok(!JSON.stringify(advice).includes("Rijdt zelf"), "only how many");
});

test("the same wish twice is one, and the fifty-first is refused instead of dropping an old one", async () => {
  const office = await actor();
  const { userId } = { userId: office.actor.requestedByUserId };
  await ask("memory.remember", { text: "Wens 0" }, office);
  assert.match((await ask("memory.remember", { text: "wens 0." }, office)).summary, /^Dat wist ik al/);
  for (let i = 1; i < 50; i++) await saveFact({ text: `Wens ${i}` }, { userId, rights: new Set() });
  assert.match(await refusal("memory.remember", { text: "Wens 50" }, office), /al 50 dingen op je eigen lijst/);
  assert.equal((await wishes(userId))[0], "Wens 0");
});

/* ----- forgetting ------------------------------------------------------------- */

test("forgetting takes a rule away and names it; one click brings it back, unless there is another by then", async (t) => {
  const { chef, client } = await pair();
  const other = await colleague();
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "block", text: "Past niet" }, other);
  const [row] = await stands();
  const forget = () => calls("memory__forget", { id: row!.id });
  assistantOn(t, [forget(), says("Weg."), forget(), says("Weg.")]);
  await signIn({ role: "owner" });
  const first = await send({ text: "Die regel mag weg" });
  assert.match(first.messages!.at(-2)!.content, /^Weggehaald: Vaste regel: Chef Een niet meer bij Hotel Noord: Past niet \(Collega Twee, .+\)\. De planning houdt hier geen rekening meer mee\.$/);
  assert.equal(await rule(chef.id, client.id), undefined);
  assert.equal((await undo(button(first))).status, 200);
  assert.equal(await rule(chef.id, client.id), "block");

  const second = await send({ text: "Toch weg" });
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "boost", text: "Weer goed" }, other);
  const kept = await undo(button(second));
  assert.deepEqual([kept.status, kept.error], [409, "Er is niets teruggezet. Niet teruggezet: de vaste regel voor Chef Een bij Hotel Noord is daarna veranderd."]);
  assert.equal(await rule(chef.id, client.id), "boost");
});

test("nobody takes away the wish of somebody else, or hears that there is one", async () => {
  const office = await actor();
  await saveFact({ text: "Ik wil korte antwoorden" }, await colleague());
  const [row] = await stands();
  assert.match(await refusal("memory.forget", { id: row!.id }, office), /staat niet \(meer\) bij wat onthouden is/);
  assert.equal((await stands()).length, 1);
});

test("what somebody said once more since then stays after a click on the button", async (t) => {
  const { chef, client } = await pair();
  const { card } = await askedFor(t, { chefId: chef.id, clientId: client.id, effect: "block", text: "Past niet" });
  const done = await decide(card!.id, "approve");
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "block", text: "Past niet" }, await colleague());
  assert.equal((await undo(button(done))).status, 409);
  assert.equal(await rule(chef.id, client.id), "block");
});

/* ----- who does not get it ----------------------------------------------------- */

test("somebody who looks along does not read the wishes, in the question or in the list", async (t) => {
  const { requests } = assistantOn(t, [calls("memory__list", {}), says("Niets.")]);
  const { id } = await signIn({ role: "super_admin" });
  await saveFact({ text: "Ik wil korte antwoorden" }, { userId: id, rights: new Set() });
  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", id);
  t.after(() => cookieJar.clear());
  await send({ text: "Wat heb je onthouden?" });
  assert.equal(requests.length, 2);
  assert.ok(!JSON.stringify(requests.map(({ body }) => body.messages)).includes("korte antwoorden"));
});

test("a chef or client has no such tool", () => {
  const names = [...tools.keys()].filter((name) => /^(mijn|onze)\./.test(name));
  assert.ok(names.length > 0 && !names.some((name) => name.includes("memory")));
});

test("a rule in words has its reason once", async () => {
  const { chef, client } = await pair();
  const by = await colleague();
  await saveFact({ chefId: chef.id, clientId: client.id, effect: "boost" }, by);
  const [fact] = await listFacts({}, by);
  assert.match(factInWords(fact!), /^Vaste regel: Chef Een graag bij Hotel Noord \(Collega Twee, /);
});

/* ----- the own list ------------------------------------------------------------ */

test("a new task goes off the list with one click, and one that was moved or done stays", async (t) => {
  const put = (body: string) => calls("reminders__create", { body, dueAt: "2027-03-01" });
  assistantOn(t, [[put("Hotel bellen"), put("Printer bestellen"), put("Offerte nakijken")], says("Staat erop.")]);
  const { id: userId } = await signIn({ role: "owner" });
  const { messages } = await send({ text: "Zet er drie dingen op" });
  const [call, printer, offer] = messages!.flatMap((m) => m.undo ?? []);
  const task = async (body: string) => (await db.select().from(officeReminders).where(eq(officeReminders.body, body)))[0];
  await postponeReminder({ userId, id: (await task("Printer bestellen"))!.id, day: "2027-03-05" });
  await finishReminder({ userId, id: (await task("Offerte nakijken"))!.id });

  assert.equal((await undo(call!.id)).outcome, 'Ongedaan gemaakt: de taak "Hotel bellen".');
  assert.equal(await task("Hotel bellen"), undefined);
  for (const one of [printer, offer]) assert.equal((await undo(one!.id)).status, 409);
  assert.ok((await task("Printer bestellen")) && (await task("Offerte nakijken")));
});

test("a task that was ticked off comes back with one click", async (t) => {
  const { id: userId } = await signIn({ role: "owner" });
  const task = await addReminder({ userId, body: "Hotel bellen", dueAt: null, wholeDay: false });
  assistantOn(t, [calls("reminders__complete", { id: task.id }), says("Klaar.")]);
  const done = await send({ text: "Hotel is gebeld" });
  assert.equal((await undo(button(done))).status, 200);
  assert.equal((await db.select().from(officeReminders))[0]!.doneAt, null);
});
