/** Twenty questions of a colleague over sixty notes: is the right note among the first five? */
import assert from "node:assert/strict";
import { test } from "node:test";

import { useDatabase } from "../_support/db";
import { makeNotes, NOTES, OTHER_WORDS, QUESTIONS } from "../_support/notes";
import { actor, ask } from "./_tools";

useDatabase();

type Found = { count: number; hits: { over: string; tekst: string }[] };

/** The questions whose note is not among the first five, with what came instead. */
async function missed(wordsFor: (n: number) => string[]): Promise<string[]> {
  const ids = await makeNotes();
  const ctx = await actor();
  const misses: string[] = [];
  for (const [n, { question, about, answer }] of QUESTIONS.entries()) {
    const id = about && ids.get(about);
    const person = !id ? {} : about.startsWith("Kok ") ? { chefId: id } : { clientId: id };
    const queries = wordsFor(n);
    const { data } = await ask<Found>("knowledge.search", { queries, ...person, limit: 5 }, ctx);
    const place = data.hits.findIndex((hit) => hit.tekst.startsWith(answer));
    if (place < 0) misses.push(`${question} [${queries.join(", ")}] gave: ${data.hits.map((hit) => hit.tekst).join(" / ") || "nothing"}`);
  }
  return misses;
}

test("every question finds its note among the first five", async () => {
  assert.deepEqual([QUESTIONS.length, OTHER_WORDS.length, NOTES.length], [20, 20, 60]);
  for (const { answer } of QUESTIONS) assert.equal(NOTES.filter(([, , , text]) => text.startsWith(answer)).length, 1, answer);
  assert.deepEqual(await missed((n) => QUESTIONS[n]!.queries), []);
});

test("with the words of somebody who did not write the notes, no more than four are missed", async () => {
  const misses = await missed((n) => OTHER_WORDS[n]!);
  assert.ok(misses.length <= 4, misses.join("\n"));
});
