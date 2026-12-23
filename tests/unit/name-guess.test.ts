/** Who may be meant when nobody has the name that was typed. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { guessNames } from "@/lib/domain/name-guess";

const guess = (typed: string, ...names: string[]) => guessNames(typed, names.map((name) => ({ value: name, name })));

test("a name with a typing error is recognised", () => {
  const cases: [typed: string, name: string][] = [
    ["Jozé Bakker", "José Bakker"],
    ["Eric", "Erik Smit"],
    ["Janssen", "Peter Jansen"],
    ["Meyer", "Anna Meijer"],
    // Two letters that changed places are one mistake.
    ["Brain Smit", "Brian Smit"],
    // Two wrong letters, in a long word.
    ["Schoonhooven-Vischer", "Schoonhoven-Visscher"],
    ["Lucasz", "Łukasz Nowak"],
    // Without the words that say nothing, and with them in one piece.
    ["vd Bergh", "Kim van den Berg"],
    ["vandeberg", "Kim van den Berg"],
    ["annemarij", "Anne-Marie Post"],
    ["Restaurant De Zonn", "De Zon B.V."],
    ["Jo Baker", "Jo Bakker"],
  ];
  for (const [typed, name] of cases) assert.deepEqual(guess(typed, name, "Fatima Yilmaz"), [name], typed);
});

test("a name that is really another one is no guess", () => {
  const cases: [typed: string, name: string][] = [
    ["Tim", "Tom Smit"],
    ["Bakker", "Barends"],
    ["Christina", "Christoffer Blom"],
    // One word fits and the other does not.
    ["Jan Bakker", "Piet Bakker"],
    ["Jo Bakker", "Piet Bakker"],
    // They only share a word that says nothing.
    ["van der Berg", "Eva van der Meer"],
    ["Hotel Noord", "Hotel Zuid"],
    ["hotel", "Hotel Zuid"],
    ["?!", "Tom Smit"],
  ];
  for (const [typed, name] of cases) assert.deepEqual(guess(typed, name), [], typed);
});

test("the closest names come first, and never more than three", () => {
  const names = ["Karin Jansens", "Wim Janssen", "Bea Jansen", "Cor Jansen", "Dirk Janssens"];
  assert.deepEqual(guess("jansen", ...names), ["Bea Jansen", "Cor Jansen", "Karin Jansens"]);
  assert.deepEqual(guess("Janssen", ...names), ["Dirk Janssens", "Wim Janssen", "Bea Jansen"]);
});

test("who has two names is given once", () => {
  const hotel = { id: 1 };
  const rows = [
    { value: hotel, name: "Zonneveld Catering" },
    { value: hotel, name: "Piet Zonneveld" },
    { value: { id: 2 }, name: "Kim Zonneveld" },
  ];
  assert.deepEqual(guessNames("Zoneveld", rows).map(({ id }) => id).sort(), [1, 2]);
});
