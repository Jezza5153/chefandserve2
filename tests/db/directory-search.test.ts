/** Finding a chef or client by the name as somebody types it, and asking back when nobody has that name. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { findChefs } from "@/lib/ai/read-model/directory";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient } from "../_support/factories";
import { actor, ask, refusal } from "./_tools";

useDatabase();

type Guess = { naam: string; stad: string | null; status: string };
type Found = { count: number; chefs?: { id: string; fullName: string }[]; clients?: { id: string; companyName: string }[]; bedoel_je?: Guess[]; notes?: string[] };

let ctx: Awaited<ReturnType<typeof actor>>;
beforeEach(async () => {
  ctx = await actor();
});
const chefsFor = (query: string, more: object = {}) => ask<Found>("chefs.find", { query, ...more }, ctx);
const clientsFor = (query: string, more: object = {}) => ask<Found>("clients.find", { query, ...more }, ctx);
const chefNames = async (query: string, more: object = {}) => (await chefsFor(query, more)).data.chefs?.map((c) => c.fullName) ?? [];
const clientNames = async (query: string, more: object = {}) => (await clientsFor(query, more)).data.clients?.map((c) => c.companyName) ?? [];

test("a chef is found by the name as people type it", async () => {
  for (const fullName of ["José van der Berg", "Anne-Marie de Wit", "Łukasz Nowak", "Zoë O'Brien", "Kim van den Heuvel"]) {
    await makeChef({ fullName });
  }
  const typed: Record<string, string[]> = {
    "José van der Berg": ["jose", "José", "JOSÉ", "Jose van der Berg", "van der berg", "berg jose", "josé v.d. berg", "vd Berg", "vanderberg"],
    "Anne-Marie de Wit": ["anne-marie", "anne marie", "annemarie", "Wit, Anne-Marie"],
    "Łukasz Nowak": ["lukasz", "Łukasz", "nowak lukasz"],
    "Zoë O'Brien": ["zoe", "o'brien", "O’Brien", "obrien"],
    "Kim van den Heuvel": ["kim", "van den Heuvel", "vd heuvel"],
  };
  for (const [name, all] of Object.entries(typed)) {
    for (const query of all) assert.deepEqual(await chefNames(query), [name], query);
  }
});

test("each word is looked up apart, and who is called that comes first", async () => {
  await makeChef({ fullName: "Bo Aarts", city: "Utrecht", notes: "Kent Vis goed", averageRating: "4.9", ratingCount: 40 });
  await makeChef({ fullName: "Tom Vis", specialties: "crème brûlée" });
  await makeChef({ fullName: "Eva Visser", city: "Den Haag" });
  assert.deepEqual(await chefNames("vis"), ["Tom Vis", "Eva Visser", "Bo Aarts"]);
  assert.deepEqual(await chefNames("vis utrecht"), ["Bo Aarts"]);
  assert.deepEqual(await chefNames("creme brulee"), ["Tom Vis"]);
  // Signs alone are no name, and no reason to show everybody.
  assert.deepEqual(await chefNames("%"), []);
  assert.deepEqual(await chefNames("?"), []);
  assert.equal((await chefNames("  ")).length, 3);
});

test("a chef nobody is called is asked back, without anything to work with", async () => {
  const one = await makeChef({ fullName: "Bart Jansen", city: "Utrecht" });
  const two = await makeChef({ fullName: "Kim Janszen" });
  await makeChef({ fullName: "Fatima Yilmaz" });
  const { data, summary } = await chefsFor("Janssen");
  assert.equal(summary, "Geen chef gevonden met die naam. Bedoel je Bart Jansen of Kim Janszen?");
  assert.deepEqual(data, {
    count: 0,
    bedoel_je: [
      { naam: "Bart Jansen", stad: "Utrecht", status: "actief" },
      { naam: "Kim Janszen", stad: null, status: "actief" },
    ],
    notes: [],
  });
  // An id is what the next tool needs, so there is none.
  for (const { id } of [one, two]) assert.ok(!JSON.stringify(data).includes(id));
  assert.equal((await chefsFor("Yilmas")).summary, "Geen chef gevonden met die naam. Bedoel je Fatima Yilmaz?");
  assert.equal((await chefsFor("Yilmas", { limit: 5 })).summary, "Geen chef gevonden met die naam. Bedoel je Fatima Yilmaz?");
  assert.equal(
    (await chefsFor("Yilmaz", { city: "Breda" })).summary,
    "Geen chef gevonden met die naam en deze eisen. Bedoel je Fatima Yilmaz?",
  );
});

test("one hit is enough not to guess", async () => {
  await makeChef({ fullName: "Bart Jansen" });
  await makeChef({ fullName: "Kim Janssen" });
  const { data } = await chefsFor("Jansen");
  assert.deepEqual([data.chefs!.map((c) => c.fullName), data.bedoel_je], [["Bart Jansen"], undefined]);
});

test("a chef who left is named as such, and found when asked for", async () => {
  await makeChef({ fullName: "Bart Jansen", status: "archived" });
  const { data, summary } = await chefsFor("bart jansen");
  assert.equal(summary, "Geen chef gevonden met die naam. Bedoel je Bart Jansen (gearchiveerd)?");
  assert.match(data.notes![0]!, /vind je met includeInactive/);
  assert.deepEqual(await chefNames("bart jansen", { includeInactive: true }), ["Bart Jansen"]);
});

test("a chef or client who was removed is not guessed either", async () => {
  await makeChef({ fullName: "Bart Jansen", deletedAt: new Date() });
  await makeClient({ companyName: "Hotel Zonnebloem", deletedAt: new Date() });
  for (const { data, summary } of [await chefsFor("Janssen"), await clientsFor("Zonneblom")]) {
    assert.equal(data.bedoel_je, undefined);
    assert.match(summary, /^Geen (chef|klant) gevonden\. Dat betekent niet dat die er niet is/);
    assert.doesNotMatch(summary, /Jansen|Zonnebloem/);
  }
});

test("a group for a message holds nobody who was only guessed", async () => {
  await makeChef({ fullName: "Bart Jansen" });
  assert.deepEqual((await findChefs({ q: "Janssen", maxLimit: 500 })).chefs, []);
});

test("a client is found by name, contact person and city, in any order", async () => {
  await makeClient({ companyName: "Hotel Zon", contactName: "Renée de Boer", city: "Rotterdam" });
  await makeClient({ companyName: "Café 't Hoekje B.V.", contactName: null, city: "Zeist" });
  for (const query of ["zon hotel", "Hotel Zon", "renee", "boer", "rotterdam zon"]) assert.deepEqual(await clientNames(query), ["Hotel Zon"], query);
  for (const query of ["cafe het hoekje", "cafe t hoekje", "'t Hoekje", "cafe zeist", "hoekje bv"]) {
    const { data, summary } = await clientsFor(query);
    if (query === "cafe het hoekje") assert.match(summary, /Bedoel je Café 't Hoekje B\.V\.\?$/);
    else assert.deepEqual(data.clients!.map((c) => c.companyName), ["Café 't Hoekje B.V."], query);
  }
  const { data, summary } = await clientsFor("Rene de Boor");
  assert.equal(summary, "Geen klant gevonden met die naam. Bedoel je Renée de Boer van Hotel Zon?");
  assert.deepEqual(data, { count: 0, bedoel_je: [{ naam: "Renée de Boer van Hotel Zon", stad: "Rotterdam", status: "prospect" }] });
});

test("clients are found by their kind", async () => {
  await makeClient({ companyName: "Hotel A", segment: "fine_dining", clientType: "hotel", status: "active" });
  await makeClient({ companyName: "Hotel B", segment: "hotel", clientType: "hotel", status: "paused" });
  await makeClient({ companyName: "Strand C", clientType: "beachclub", status: "active" });
  assert.deepEqual(await clientNames("", { clientType: "hotel" }), ["Hotel A", "Hotel B"]);
  assert.deepEqual(await clientNames("", { segment: "fine_dining" }), ["Hotel A"]);
  assert.deepEqual(await clientNames("", { status: "active" }), ["Hotel A", "Strand C"]);
  assert.deepEqual(await clientNames("hotel", { status: "paused" }), ["Hotel B"]);
  assert.match((await clientsFor("", { segment: "michelin" })).summary, /Misschien is de soort niet ingevuld/);
  assert.match(await refusal("clients.find", { clientType: "sauna" }, ctx), /Ongeldige invoer/);
});

test("a word is not found across two parts of a name, and one letter is the start of a word", async () => {
  for (const fullName of ["Anne van Dijk", "Johan Nagel", "Jan de Vries", "Marja de Vries", "Kim vd Berg", "Lou v.d. Berg", "Bo van den Berg"]) {
    await makeChef({ fullName });
  }
  for (const query of ["eva", "anna"]) assert.deepEqual(await chefNames(query), [], query);
  assert.deepEqual(await chefNames("J. de Vries"), ["Jan de Vries"]);
  for (const query of ["vd Berg", "v.d. Berg", "v/d berg", "Berg, v.d."]) {
    assert.deepEqual((await chefNames(query)).sort(), ["Bo van den Berg", "Kim vd Berg", "Lou v.d. Berg"], query);
  }
});

test("somebody who only has the word in the notes is not given as the chef who is called that", async () => {
  await makeChef({ fullName: "Bo Aarts", notes: "Werkte samen met Janssen, maakt sushi" });
  const other = await makeChef({ fullName: "Bart Jansen" });
  const { data, summary } = await chefsFor("Janssen");
  assert.equal(summary, "1 chef(s) gevonden, op tekst in het profiel of de notities en niet op naam.");
  assert.deepEqual(data.chefs!.map((c) => c.fullName), ["Bo Aarts"]);
  assert.deepEqual(data.notes, ["Geen van deze chefs heet zo. De naam lijkt wel op: Bart Jansen."]);
  assert.ok(!JSON.stringify(data).includes(other.id));

  assert.deepEqual((await chefsFor("sushi")).data.notes, []);
  assert.equal((await chefsFor("aarts sushi")).summary, "1 chef(s) gevonden.");
  assert.equal((await chefsFor("")).summary, "2 chef(s) gevonden.");
});

test("two who have the same name are told apart, and one client is asked about once", async () => {
  await makeChef({ fullName: "Jan de Vries", city: "Breda" });
  await makeChef({ fullName: "Jan de Vries", city: "Ede" });
  assert.match((await chefsFor("de Vriez")).summary, /Bedoel je Jan de Vries uit (Breda of Jan de Vries uit Ede|Ede of Jan de Vries uit Breda)\?$/);

  await makeClient({ companyName: "Zonneveld Catering", contactName: "Piet Zonneveld" });
  await makeClient({ companyName: "Kim Bakker", contactName: "Kim Bakker" });
  assert.equal((await clientsFor("Zoneveld")).summary, "Geen klant gevonden met die naam. Bedoel je Zonneveld Catering?");
  assert.equal((await clientsFor("Kim Baker")).summary, "Geen klant gevonden met die naam. Bedoel je Kim Bakker?");
});

test("whatever somebody types is only text to look for", async () => {
  await makeChef({ fullName: "Bart Jansen", notes: "Korting van 100%" });
  await makeClient({ companyName: "Hotel Zon" });
  for (const query of ["_", "'", '"', "\\", "(", "[", "🍕", "x".repeat(200), "'; drop table chefs; --", "b.*n", "^", "$", "\\m"]) {
    assert.deepEqual([await chefNames(query), await clientNames(query)], [[], []], query);
  }
  assert.deepEqual(await chefNames("100%"), ["Bart Jansen"]);
  assert.deepEqual(await chefNames("Jansen 🍕"), ["Bart Jansen"]);
});
