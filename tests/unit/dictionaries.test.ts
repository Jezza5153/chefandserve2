/** The chef portal in two languages: every sentence is there twice. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { en } from "@/lib/i18n/dictionaries/en";
import { nl } from "@/lib/i18n/dictionaries/nl";

function sentences(part: object, path = ""): [string, string][] {
  return Object.entries(part).flatMap(([key, value]) =>
    typeof value === "string" ? [[`${path}${key}`, value] as [string, string]] : sentences(value as object, `${path}${key}.`),
  );
}

test("both languages have the same sentences, with the same gaps to fill in", () => {
  const dutch = new Map(sentences(nl));
  const english = new Map(sentences(en));
  assert.deepEqual([...english.keys()].sort(), [...dutch.keys()].sort());
  const gaps = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const [key, text] of dutch) {
    assert.deepEqual(gaps(english.get(key)!), gaps(text), key);
    assert.equal(english.get(key)!.trim() === "", text.trim() === "", key);
  }
});
