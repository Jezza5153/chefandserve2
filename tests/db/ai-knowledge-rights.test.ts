/** The assistant searches notes only as far as the person who asks may read them. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { db } from "@/lib/db/client";
import { chefs, clients, contactLogs, dossierNotes, inboundMessages, matchIntel, placementComments } from "@/lib/db/schema";
import { searchNotes } from "@/lib/domain/note-search";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makeUser } from "../_support/factories";
import { onFetch } from "../_support/preload";
import { settings } from "./_assistant";
import { ask } from "./_tools";

useDatabase();

const ABOUT_CHEF = ["chef contact", "chef dossier", "chef page"];
const ABOUT_CLIENT = ["client contact", "client dossier", "client page"];

/** The same word in every place where notes are kept, about one chef and one client. */
async function notes() {
  const { chef, client, placement } = await makeJob({ placement: { notes: "parkeren placement" } });
  await db.update(chefs).set({ notes: "parkeren chef page" });
  await db.update(clients).set({ notes: "parkeren client page" });
  const spoken = { channel: "phone", outcome: "spoken" };
  await db.insert(contactLogs).values([
    { ...spoken, targetType: "chef", targetId: chef.id, note: "parkeren chef contact" },
    { ...spoken, targetType: "client", targetId: client.id, note: "parkeren client contact" },
  ]);
  await db.insert(dossierNotes).values([
    { chefId: chef.id, body: "parkeren chef dossier" },
    { clientId: client.id, body: "parkeren client dossier" },
  ]);
  await db.insert(matchIntel).values({ chefId: chef.id, clientId: client.id, note: "parkeren pair" });
  const comment = { placementId: placement.id, visibility: "internal" as const };
  await db.insert(placementComments).values([
    { ...comment, authorKind: "client", body: "parkeren comment" },
    { ...comment, authorKind: "system", body: "parkeren system" },
  ]);
  await db.insert(inboundMessages).values({ fromEmail: "iemand@test.invalid", subject: "parkeren mail" });
  return { chef, client };
}

type Found = { count: number; more: boolean; hits: { over: string; tekst: string }[] };
const places = (hits: { tekst: string }[]) => hits.map((hit) => hit.tekst.replace("parkeren ", "")).sort();

async function askAs(role: "owner" | "planner", more: object = {}) {
  const user = await makeUser();
  const person = { requestedByUserId: user.id, requestedByRole: role, paServiceUserId: user.id, effectivePerms: new Set(ROLE_GRANTS[role]) };
  return ask<Found>("knowledge.search", { queries: ["parkeren"], ...more }, { channel: "dashboard", actor: person });
}

test("a planner finds the notes about chefs, the owner also those about clients", async () => {
  await notes();
  assert.deepEqual(places((await askAs("planner")).data.hits), ABOUT_CHEF);
  assert.deepEqual(places((await askAs("owner")).data.hits), [...ABOUT_CHEF, ...ABOUT_CLIENT, "comment", "pair"].sort());
});

test("the answer for a planner is the same whether or not there are notes about a client", async () => {
  const client = await makeClient();
  const chef = await makeChef({ notes: "parkeren chef page" });
  const questions = [{}, { clientId: client.id }, { clientId: "nobody" }, { chefId: chef.id, clientId: client.id }, { limit: 1 }];
  const answers = async () => {
    const all = [];
    for (const question of questions) all.push(await askAs("planner", question));
    return all;
  };
  const before = await answers();
  await db.update(clients).set({ notes: "parkeren client page" });
  await db.insert(dossierNotes).values({ clientId: client.id, body: "parkeren client dossier" });
  await db.insert(contactLogs).values({ targetType: "client", targetId: client.id, channel: "phone", note: "parkeren client contact" });
  await db.insert(matchIntel).values({ chefId: chef.id, clientId: client.id, note: "parkeren pair" });
  assert.deepEqual(await answers(), before);

  // It says what it did not look at, every time.
  for (const { summary } of before) assert.match(summary, /Notities over klanten heb ik niet doorzocht: die mag je niet bekijken\.$/);
  assert.deepEqual(before.map(({ data }) => data.count), [1, 0, 0, 1, 1]);
  assert.doesNotMatch((await askAs("owner")).summary, /niet doorzocht/);
});

test("each place asks for its own right", async () => {
  await notes();
  const found = async (...rights: string[]) => places((await searchNotes({ queries: ["parkeren"], limit: 20 }, new Set(rights))).hits);
  assert.deepEqual(await found(), []);
  assert.deepEqual(await found("shifts.read"), []);
  assert.deepEqual(await found("chefs.read", "shifts.read"), ["chef contact"]);
  // The notes about a chef stand on a page that asks for more than looking.
  assert.deepEqual(await found("chefs.read", "chefs.write", "shifts.read"), ABOUT_CHEF);
  assert.deepEqual(await found("clients.read", "shifts.read"), ABOUT_CLIENT);
  // A note about a chef at a client takes both, and what was said at a shift the shift as well.
  assert.deepEqual(await found("chefs.read", "clients.read"), ["chef contact", ...ABOUT_CLIENT, "pair"]);
});

test("nothing is found about a chef or client who was removed", async () => {
  await notes();
  await db.update(clients).set({ deletedAt: new Date() });
  assert.deepEqual(places((await askAs("owner")).data.hits), ABOUT_CHEF);
  await db.update(chefs).set({ deletedAt: new Date() });
  const { data, summary } = await askAs("owner");
  assert.deepEqual(data, { count: 0, more: false, hits: [] });
  assert.equal(summary, "Niets gevonden in de notities. Dat betekent niet dat het er niet is: probeer een ander woord.");
});

test("a search asks nobody outside, also with a key for a supplier", async (t: TestContext) => {
  await notes();
  settings(t, { OPENAI_API_KEY: "sk-test" });
  const asked: string[] = [];
  t.after(
    onFetch((url) => {
      if (!url.includes("openai.com")) return undefined;
      asked.push(url);
      return Promise.resolve(Response.json({ data: [{ embedding: Array(1536).fill(0.1) }] }));
    }),
  );
  assert.equal((await askAs("owner")).data.count, 8);
  assert.deepEqual(asked, []);
});
