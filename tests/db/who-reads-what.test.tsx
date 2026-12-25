/** What somebody gets to read about chefs and clients, from the assistant and on the page: as far as the own rights go. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import ChefsPage from "@/app/(admin)/admin/business/chefs/page";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import type { ToolContext } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import { chefs, clients, contactLogs, dossierNotes } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { show, words } from "./_chef-portal";
import { ask, refusal } from "./_tools";

useDatabase();

/** The three kinds of people in the office. The last role is one that the owner made. */
type Person = "owner" | "planner" | "own role";
const PEOPLE: Record<Person, { role: string; grants?: string[] }> = {
  owner: { role: "owner" },
  planner: { role: "planner" },
  "own role": { role: "looks_along", grants: ["chefs.read", "reminders.write", "assistant.use"] },
};

async function as(person: Person): Promise<ToolContext> {
  const user = await signIn(PEOPLE[person]);
  return { channel: "dashboard", actor: await resolveAiActor(user.id) };
}
const everybody = (name: string, body: (person: Person, t: TestContext) => Promise<void>) => {
  for (const person of Object.keys(PEOPLE) as Person[]) test(`${name}: ${person}`, (t) => body(person, t));
};

const spoke = (targetType: "chef" | "client", targetId: string, note: string) =>
  db.insert(contactLogs).values({ targetType, targetId, channel: "phone", outcome: "spoken", note });

/* ----- contact moments ---------------------------------------------------------------- */

everybody("contact moments with a client are for who may see clients, with a chef for who may see chefs", async (person) => {
  const ctx = await as(person);
  const { chef, client } = await makeJob();
  await spoke("chef", chef.id, "parkeren chef");
  await spoke("client", client.id, "parkeren klant");
  type Timeline = { entries: { note: string }[] };
  const timeline = (targetType: "chef" | "client", targetId: string) => ask<Timeline>("contacts.timeline", { targetType, targetId }, ctx);
  assert.deepEqual((await timeline("chef", chef.id)).data.entries.map((e) => e.note), ["parkeren chef"]);

  // The search over all notes keeps to the same line.
  const { data } = await ask<{ hits: { tekst: string }[] }>("knowledge.search", { queries: ["parkeren"] }, ctx);
  const found = data.hits.map((hit) => hit.tekst).sort();
  if (person === "owner") {
    assert.deepEqual((await timeline("client", client.id)).data.entries.map((e) => e.note), ["parkeren klant"]);
    assert.deepEqual(found, ["parkeren chef", "parkeren klant"]);
    return;
  }
  assert.deepEqual(found, ["parkeren chef"]);
  // The same words for a client with contact moments, one without, one who was removed and none at all.
  const quiet = await makeClient();
  const gone = await makeClient({ deletedAt: new Date() });
  for (const targetId of [client.id, quiet.id, gone.id, crypto.randomUUID()]) {
    assert.equal(
      await refusal("contacts.timeline", { targetType: "client", targetId }, ctx),
      '"Contactgeschiedenis (chef of klant)" is niet gelukt: contactmomenten met klanten mag je niet bekijken',
    );
  }
});

test("contact moments with somebody who was removed are not given", async () => {
  const ctx = await as("owner");
  const { chef, client } = await makeJob();
  await spoke("chef", chef.id, "parkeren chef");
  await spoke("client", client.id, "parkeren klant");
  await db.update(chefs).set({ deletedAt: new Date() });
  await db.update(clients).set({ deletedAt: new Date() });
  assert.match(await refusal("contacts.timeline", { targetType: "chef", targetId: chef.id }, ctx), /deze chef bestaat niet \(meer\)/);
  assert.match(await refusal("contacts.timeline", { targetType: "client", targetId: client.id }, ctx), /deze klant bestaat niet \(meer\)/);
});

/* ----- the notes about a chef ---------------------------------------------------------- */

type Found = { count: number; chefs?: { fullName: string }[]; notes: string[] };
const NOT_THE_NOTES = "In de notities over chefs heb ik niet gezocht: die mag je niet bekijken.";
const names = ({ data }: { data: Found }) => (data.chefs ?? []).map((chef) => chef.fullName);

everybody("the assistant finds a chef by a word in the notes only for who may read them", async (person) => {
  const ctx = await as(person);
  const noted = await makeChef({ fullName: "Bart Jansen", notes: null });
  await makeChef({ fullName: "Kim de Boer", specialties: "sushi", notes: null });
  const questions = [{ query: "vispan" }, { query: "Bart vispan" }, { query: "Janssen vispan" }, { query: "vispan", city: "Utrecht" }, { query: "sushi" }];
  const answers = async () => {
    const all = [];
    for (const question of questions) all.push(await ask<Found>("chefs.find", question, ctx));
    return all;
  };
  const without = await answers();
  await db.update(chefs).set({ notes: "neemt een vispan mee" }).where(eq(chefs.id, noted.id));
  const [vispan, , , , sushi] = await answers();
  assert.deepEqual(names(sushi!), ["Kim de Boer"]);

  if (person === "own role") {
    // Not a hit, not a count, not a sentence that differs.
    assert.deepEqual(await answers(), without);
    assert.deepEqual(names(vispan!), []);
    for (const { data } of without) assert.ok(data.notes.includes(NOT_THE_NOTES));
    assert.equal(sushi!.summary, "1 chef(s) gevonden, op tekst in het profiel en niet op naam.");
    assert.deepEqual((await ask<Found>("chefs.find", {}, ctx)).data.notes, [], "nobody looked for a word");
    return;
  }
  assert.deepEqual(names(vispan!), ["Bart Jansen"]);
  assert.equal(vispan!.summary, "1 chef(s) gevonden, op tekst in het profiel of de notities en niet op naam.");
  assert.doesNotMatch(JSON.stringify(vispan), /neemt een|niet gezocht/);
});

everybody("the list of chefs finds a chef by a word in the notes only for who may read them", async (person) => {
  await as(person);
  await makeChef({ fullName: "Bart Jansen", notes: null, status: "active" });
  const list = async (q: string) => show(await ChefsPage({ searchParams: Promise.resolve({ q }) }), "/admin/business/chefs");
  const without = await list("vispan");
  assert.match(words(without), /Geen chefs gevonden/);
  await db.update(chefs).set({ notes: "neemt een vispan mee" });
  if (person === "own role") assert.equal(await list("vispan"), without);
  else assert.match(await list("vispan"), /Bart Jansen/);
  assert.match(await list("bart"), /Bart Jansen/);
});

everybody("the search over all notes looks in those about a chef only for who may read them", async (person) => {
  const ctx = await as(person);
  const chef = await makeChef({ notes: null });
  await spoke("chef", chef.id, "parkeren contact");
  const search = (more: object = {}) =>
    ask<{ count: number; hits: { tekst: string }[] }>("knowledge.search", { queries: ["parkeren"], ...more }, ctx);
  const without = [await search(), await search({ chefId: chef.id }), await search({ limit: 1 })];
  await db.update(chefs).set({ notes: "parkeren page" });
  await db.insert(dossierNotes).values({ chefId: chef.id, body: "parkeren dossier" });
  const now = [await search(), await search({ chefId: chef.id }), await search({ limit: 1 })];

  const LEFT_OUT = /Van chefs heb ik alleen de contactmomenten doorzocht: de notities mag je niet bekijken\./;
  if (person === "own role") {
    assert.deepEqual(now, without);
    assert.deepEqual(now.map(({ data }) => data.count), [1, 1, 1]);
    for (const { summary } of now) assert.match(summary, LEFT_OUT);
    // Also when nothing is found: that may be because of what was left out.
    assert.match((await ask("knowledge.search", { queries: ["vispan"] }, ctx)).summary, LEFT_OUT);
    return;
  }
  assert.deepEqual(now[0]!.data.hits.map((hit) => hit.tekst).sort(), ["parkeren contact", "parkeren dossier", "parkeren page"]);
  assert.doesNotMatch(now[0]!.summary, LEFT_OUT);
});

/* ----- a mail address ------------------------------------------------------------------- */

everybody("the assistant sends a reminder about hours and hears how many got it, not on which address", async (person, t) => {
  const ctx = await as(person);
  const job = async (status: "draft" | "submitted") => {
    const { chef, client, shift, placement } = await makeJob();
    const hours = await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status });
    return { chef, client, hoursId: hours.id };
  };
  const ofChef = await job("draft");
  const ofClient = await job("submitted");
  const remind = (hoursId: string) => ask("hours.send_reminder", { hoursId }, ctx);
  assert.deepEqual(await remind(ofChef.hoursId), {
    data: { hoursId: ofChef.hoursId, party: "chef", recipients: 1 },
    summary: "Herinnering gestuurd naar de chef (1 ontvanger).",
  });
  assert.deepEqual(await remind(ofClient.hoursId), {
    data: { hoursId: ofClient.hoursId, party: "klant", recipients: 1 },
    summary: "Herinnering gestuurd naar de klant (1 ontvanger).",
  });
  assert.deepEqual(mails.map((mail) => mail.to), [[ofChef.chef.email], [ofClient.client.email]]);

  // The mail service names the address when it refuses one.
  t.mock.method(console, "error", () => {});
  const [chefAgain, clientAgain] = [await job("draft"), await job("submitted")];
  for (const [hoursId, email] of [[chefAgain.hoursId, chefAgain.chef.email], [clientAgain.hoursId, clientAgain.client.email]] as const) {
    mailService.refuse = `${email} is not a valid address`;
    const why = await refusal("hours.send_reminder", { hoursId }, ctx);
    assert.match(why, /De mail is niet verstuurd\. Controleer het e-mailadres en probeer het opnieuw\./);
    assert.doesNotMatch(why, /@/);
  }
});
