/** Reading the files of the old planning system: Dutch time, Excel's habits, and who is meant. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { decodeFile, readHours, readPlaces, readShifts } from "@/lib/domain/old-system-file";
import { makeMatcher } from "@/lib/domain/old-system-match";

const fixture = (name: string) => decodeFile(readFileSync(`tests/fixtures/old-system/${name}.csv`));

const HEADER = "dienst;klantnummer;klant;datum;van;tot;functie;aantal;klanttarief;cheftarief;stad;locatie";
/** One shift on this day, from the file to what is read. */
const shift = (datum: string, van: string, tot: string, rest = "Commis;1;40;25;;") =>
  readShifts(`${HEADER}\n1;1;Hotel;${datum};${van};${tot};${rest}\n`).rows[0];
const times = (datum: string, van: string, tot: string) => {
  const { value, problem } = shift(datum, van, tot);
  return value ? [value.startsAt.toISOString(), value.endsAt.toISOString()] : problem;
};

test("the example files are read without a remark", () => {
  for (const { rows, unusedColumns } of [readShifts(fixture("diensten")), readPlaces(fixture("chefs")), readHours(fixture("uren"))]) {
    assert.ok(rows.length >= 3);
    assert.deepEqual(rows.filter((r) => r.problem), []);
    assert.deepEqual(unusedColumns, []);
  }
});

test("the examples in the document can be read too", () => {
  const document = readFileSync("docs/ops/moving-from-the-old-system.md", "utf8");
  const [shifts, chefs, hours] = [...document.matchAll(/```csv\n([\s\S]*?)```/g)].map((block) => block[1]);
  for (const { rows } of [readShifts(shifts), readPlaces(chefs), readHours(hours)]) {
    assert.ok(rows.length);
    assert.deepEqual(rows.filter((r) => r.problem), []);
  }
});

test("times are Dutch, in winter, in summer and past midnight", () => {
  assert.deepEqual(times("2027-01-11", "08:00", "16:30"), ["2027-01-11T07:00:00.000Z", "2027-01-11T15:30:00.000Z"]);
  assert.deepEqual(times("12-7-2027", "8:00", "16.30"), ["2027-07-12T06:00:00.000Z", "2027-07-12T14:30:00.000Z"]);
  assert.deepEqual(times("2027-12-31", "22:00", "06:00"), ["2027-12-31T21:00:00.000Z", "2028-01-01T05:00:00.000Z"]);
  assert.deepEqual(times("2027-01-11", "16:00", "24:00"), ["2027-01-11T15:00:00.000Z", "2027-01-11T23:00:00.000Z"]);
});

test("a night shift lasts an hour less when the clock goes forward and an hour more when it goes back", () => {
  assert.deepEqual(times("2027-03-27", "22:00", "06:00"), ["2027-03-27T21:00:00.000Z", "2027-03-28T04:00:00.000Z"]);
  assert.deepEqual(times("2027-10-30", "22:00", "06:00"), ["2027-10-30T20:00:00.000Z", "2027-10-31T05:00:00.000Z"]);
  assert.match(String(times("2027-03-27", "22:00", "02:30")), /bestaat niet/);
  assert.match(String(times("2027-10-30", "22:00", "02:30")), /twee keer/);
  assert.deepEqual(times("2027-10-30", "22:00", "02:30z"), ["2027-10-30T20:00:00.000Z", "2027-10-31T00:30:00.000Z"]);
  assert.deepEqual(times("2027-10-30", "22:00", "02:30w"), ["2027-10-30T20:00:00.000Z", "2027-10-31T01:30:00.000Z"]);
});

test("a cell that can mean two things is refused, with every fault of the row at once", () => {
  assert.match(String(times("2027-02-30", "08:00", "16:00")), /geen datum/);
  assert.match(String(times("2027-02-03", "08:00", "08:00")), /gelijk/);
  // An English Excel writes 11 January as 1/11/2027.
  assert.match(String(times("1/11/2027", "08:00", "16:00")), /geen datum/);
  assert.match(shift("2027-01-11", "08:00", "16:00", "Commis;1;4550;25;;").problem!, /geen bedrag/);
  const { problem } = shift("2027-01-11", "8 uur", "16:00", "Tovenaar;0;1.250;25;;");
  for (const part of ["van", "functie", "aantal", "klanttarief"]) assert.match(problem!, new RegExp(part));
  const hours = readHours(fixture("uren").replace("nee;nee;nee", "nee;;nee").replace("17:00;30", "17:00;900"));
  assert.match(hours.rows[0].problem!, /gefactureerd is leeg/);
  assert.match(hours.rows[1].problem!, /pauze is langer/);
});

test("Excel's quotes, comma files, empty lines and old character set are understood", () => {
  const { rows } = readShifts(
    `\uFEFF${HEADER.replaceAll(";", ",")}\r\n\r\n7,1,"Bar ""Zon"", Noord",2027-01-11,08:00,16:00,souschef,1,"45,5",,,"Kade 1\r\nachterom"\r\n`,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].line, 3);
  const { client, clientRateCents, chefRateCents, roleNeeded, location } = rows[0].value!;
  assert.deepEqual([client, clientRateCents, chefRateCents, roleNeeded], ['Bar "Zon", Noord', 4550, null, "sous_chef"]);
  assert.match(location!, /achterom/);
  assert.equal(decodeFile(Uint8Array.from([0x43, 0x61, 0x66, 0xe9])), "Café");
});

test("a loose quote or a loose comma never swallows a shift or moves a rate", () => {
  const row = (n: number, place: string) => `${n};1;Hotel;2027-01-11;08:00;16:00;Commis;1;40;25;;${place}`;
  const { rows } = readShifts([HEADER, row(1, 'Oven 60"'), row(2, ""), row(3, 'Oven 60"')].join("\n"));
  assert.deepEqual(rows.map((r) => [r.number, r.value?.location]), [["1", 'Oven 60"'], ["2", null], ["3", 'Oven 60"']]);
  assert.throws(() => readShifts([HEADER, row(1, ""), row(2, '"Kade'), row(3, '"Kade')].join("\n")), /Rij 3: een aanhalingsteken/);
  assert.throws(() => readShifts([HEADER, row(1, '"Kade')].join("\n")), /Rij 2: een aanhalingsteken/);

  const commas = readShifts(`${HEADER.replaceAll(";", ",")}\n1,1,Hotel,2027-01-11,08:00,16:00,Commis,1,45,50,28,00,,\n`);
  assert.match(commas.rows[0].problem!, /meer cellen dan kolommen/);
});

test("a missing column stops the file and an unknown one is named", () => {
  assert.throws(() => readPlaces("dienst;chefnummer;chef;cheftarief;cheftarief\n"), /twee keer: cheftarief/);
  assert.throws(() => readPlaces("dienst;chef\n1;Noor\n"), /chefnummer, cheftarief/);
  assert.deepEqual(readPlaces("dienst;chefnummer;chef;cheftarief;tarief\n").unusedColumns, ["tarief"]);
});

/* ----- who is meant ----- */

const known = (...names: string[]) => names.map((name, i) => ({ id: `id${i}`, name, oldNumber: null as string | null }));
const ask = (kind: "client" | "chef", here: ReturnType<typeof known>, ...asked: [number: string, name: string][]) => {
  const all = asked.map(([number, name]) => ({ number, name }));
  const match = makeMatcher(kind, here, all);
  return all.map((who) => {
    const answer = match(who);
    return "id" in answer ? `${answer.name} (${answer.how})` : answer.problem;
  });
};

test("the old number wins from the name, and capitals, accents and spaces do not matter", () => {
  const here = known("Café Zonsteen", "Hotel Eik");
  here[1].oldNumber = "101";
  assert.deepEqual(ask("client", here, ["101", "Eikhotel Nieuwe Naam"], ["102", " cafe  ZONSTEEN "]), [
    "Hotel Eik (number)",
    "Café Zonsteen (name)",
  ]);
});

test("one name inside the other counts, names that only look alike never do", () => {
  const here = known("Hotel Valk Noordstad - Eik", "Zonsteen B.V.");
  const [eik, zon, typo] = ask("client", here, ["1", "Eik Hotel Maatschappij Noordstad"], ["2", "Zonsteen"], ["3", "Zonsten BV"]);
  assert.match(eik, /niet gevonden/);
  assert.equal(zon, "Zonsteen B.V. (name)");
  assert.match(typo, /niet gevonden/);
});

test("two that fit, or a word that says nothing, is for a person", () => {
  const here = known("Bistro Eik Noord", "Bistro Eik Zuid", "Hotel Linde");
  const [eik, hotel] = ask("client", here, ["1", "Bistro Eik"], ["2", "Hotel"]);
  assert.match(eik, /meer dan een/);
  assert.match(hotel, /niet gevonden/);
  assert.match(ask("chef", known("Noor Testman"), ["", "Noor"])[0], /niet gevonden/);
  const namesakes = known("Noor Testman", "Noor Testman");
  assert.match(ask("chef", namesakes, ["", "Noor Testman"])[0], /meer dan een/);
  // That person puts the code of the page in the file.
  const byCode = makeMatcher("chef", namesakes, [{ number: "901", name: "id1" }])({ number: "901", name: "id1" });
  assert.equal("id" in byCode && byCode.id, "id1");
});

test("two old numbers never end up at one record", () => {
  const venues: [string, string][] = [["1", "Hotel Linde Noord"], ["2", "Hotel Linde Zuid"]];
  for (const answer of ask("client", known("Hotel Linde"), ...venues)) assert.match(answer, /in hetzelfde bestand ook/);
  // The one with exactly that name is certain, the other is not.
  const [sure, unsure] = ask("client", known("Hotel Linde"), ["1", "Hotel Linde"], ["2", "Hotel Linde Zuid"]);
  assert.equal(sure, "Hotel Linde (name)");
  assert.match(unsure, /in hetzelfde bestand ook/);
  const linked = known("Hotel Linde");
  linked[0].oldNumber = "1";
  assert.match(ask("client", linked, ["2", "Hotel Linde"])[0], /al bij oud nummer 1/);
});

test("one old number for two clients here goes by the name", () => {
  const here = known("Linde — Noord", "Linde — Zuid");
  here[0].oldNumber = "1";
  assert.match(ask("client", here, ["1", "Linde — Zuid"])[0], /hoort bij Linde — Noord, maar de naam past bij Linde — Zuid/);
  // Not the exact name either, and neither is the name of the company as a whole certain.
  for (const name of ["Hotel Linde Zuid", "Linde"]) assert.match(ask("client", here, ["1", name])[0], /past bij Linde — Zuid/);
  here[1].oldNumber = "1";
  const [north, south, neither] = ask("client", here, ["1", "Linde — Noord"], ["1", "Linde — Zuid"], ["1", "Linde"]);
  assert.deepEqual([north, south], ["Linde — Noord (number)", "Linde — Zuid (number)"]);
  assert.match(neither, /Linde — Noord en Linde — Zuid/);
});
