/** Searching the notes about chefs and clients by Dutch word forms, with an index that is used for it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { dossierNotes } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient } from "../_support/factories";

useDatabase();

const words = sql`to_tsvector('dutch', ${dossierNotes.body})`;
const find = async (typed: string) =>
  (
    await db
      .select({ body: dossierNotes.body })
      .from(dossierNotes)
      .where(sql`${words} @@ websearch_to_tsquery('dutch', ${typed})`)
      .orderBy(dossierNotes.body)
  ).map((note) => note.body);

test("a word finds its other forms, whichever of them was written down", async () => {
  const chef = await makeChef();
  const client = await makeClient();
  await db.insert(dossierNotes).values([
    { chefId: chef.id, body: "Er kwam een klacht over de keuken." },
    { chefId: chef.id, body: "Werkt graag in grote hotels" },
    { clientId: client.id, body: "Alle klachten zijn opgelost." },
  ]);
  const both = ["Alle klachten zijn opgelost.", "Er kwam een klacht over de keuken."];
  assert.deepEqual(await find("klachten"), both);
  assert.deepEqual(await find("KLACHT"), both);
  assert.deepEqual(await find("hotel"), ["Werkt graag in grote hotels"]);
  assert.deepEqual(await find("klacht hotel"), []);
  assert.deepEqual(await find("klacht or hotel"), [...both, "Werkt graag in grote hotels"]);
  // A word that stands in every sentence is no reason to find one.
  assert.deepEqual(await find("de"), []);
});

test("the search reads the index and not every note", async () => {
  await db.execute(sql`set enable_seqscan = off`);
  try {
    const plan = await db.execute(sql`explain select id from ${dossierNotes} where ${words} @@ websearch_to_tsquery('dutch', 'klachten')`);
    assert.match(JSON.stringify(plan.rows), /dossier_notes_body_words/);
  } finally {
    await db.execute(sql`reset enable_seqscan`);
  }
});
