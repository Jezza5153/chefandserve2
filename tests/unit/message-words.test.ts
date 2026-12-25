/** Which day, hour or number words name. When they can mean two things they name nothing. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { daysNamed, hoursNamed, numberNamed, type Named } from "@/lib/ai/read-model/message-words";

/** Thursday. */
const FROM = "2027-01-07";
const short = ({ value, sure }: Named<string>) => `${sure ? "=" : "~"}${value}`;
/** The days in `words`, which stand in `source`. */
const days = (words: string, source = words, from = FROM) => daysNamed(source, source.indexOf(words), words, from).map(short).join(" ");

test("a day that is written with its month", () => {
  for (const words of ["vrijdag 8 januari", "vr 8 jan", "vrijdag 08-01", "8/1", "8-1-27", "08.01.2027", "2027-01-08", "de 8e januari", "friday january 8th", "8 januari 2027", "2 koks op 8 januari van 10 tot 18"]) {
    assert.equal(days(words), "=2027-01-08", words);
  }
  assert.equal(days("8, 9 en 11 januari"), "=2027-01-08 =2027-01-09 =2027-01-11");
  assert.equal(days("30 januari t/m 2 februari"), "=2027-01-30 ~2027-01-31 ~2027-02-01 =2027-02-02");
  assert.equal(days("8-1 en 12-1"), "=2027-01-08 =2027-01-12");
  // Without a year it is the next one, except for a day of the past month.
  assert.equal(days("8 januari", "8 januari", "2026-12-20"), "=2027-01-08");
  assert.equal(days("28 december", "28 december", FROM), "=2026-12-28");
  assert.equal(days("31 februari"), "");
});

test("a day that follows from the day of the message", () => {
  const counted: [string, string][] = [
    ["vandaag", "~2027-01-07"],
    ["morgenavond", "~2027-01-08"],
    ["overmorgen", "~2027-01-09"],
    ["the day after tomorrow", "~2027-01-09"],
    ["aanstaande zaterdag", "~2027-01-09"],
    ["donderdag, vrijdag en zaterdag", "~2027-01-08 ~2027-01-09"],
    ["vrijdagmorgen", "~2027-01-08"],
    ["volgende week vrijdag", "~2027-01-15"],
    ["vrijdag t/m zondag", "~2027-01-08 ~2027-01-09 ~2027-01-10"],
    ["vrijdag de 15e", "~2027-01-15"],
    ["vrijdag 15", "~2027-01-15"],
    ["vrijdag 10 tot 18 uur", "~2027-01-08"],
    // The fifteenth is a Friday too, but these are hours.
    ["vrijdag 15-23 uur", "~2027-01-08"],
    ["vrijdag 8-12 uur", "~2027-01-08"],
    ["vrijdag van 10 tot 18", "~2027-01-08"],
  ];
  for (const [words, right] of counted) assert.equal(days(words), right, words);
});

test("what can be two days, or no day at all, is nothing", () => {
  // The message is of a Thursday.
  for (const words of ["donderdag", "volgende vrijdag", "next friday", "elke vrijdag", "afgelopen maandag", "vrijdag over een week", "vrijdag over 14 dagen", "vrijdag in week 5", "over twee weken", "binnenkort", "vrijdag 9", "goede morgen", "in de morgen"]) {
    assert.equal(days(words), "", words);
  }
});

test("what stands beside the words counts too", () => {
  assert.equal(days("9 januari", "graag op vrijdag 9 januari"), "");
  assert.equal(days("9 januari", "graag op zaterdag 9 januari"), "=2027-01-09");
  assert.equal(days("morgen", "morgen (dinsdag) graag"), "");
  assert.equal(days("8 januari", "8 januari 2028"), "");
  // Only half of the date was copied.
  for (const source of ["vrijdag 15 januari", "vrijdag 15-1", "vrijdag de 15e"]) assert.equal(days("vrijdag", source), "", source);
  // Only half of which day it is was copied.
  for (const source of ["volgende week vrijdag", "volgende vrijdag", "vorige week vrijdag", "elke vrijdag", "vrijdag volgende week", "vrijdag over twee weken", "vrijdag 2 koks in week 5"]) {
    assert.equal(days("vrijdag", source), "", source);
  }
  for (const source of ["goede morgen, graag", "om 7 uur in de morgen", "elke morgen"]) assert.equal(days("morgen", source), "", source);
  for (const source of ["vrijdag 10-18 uur", "vrijdag 10 tot 18 uur", "vrijdag 2 koks", "vrijdag deze week", "vrijdag 2 koks en volgende week 3"]) {
    assert.equal(days("vrijdag", source), "~2027-01-08", source);
  }
});

test("hours, with what else they can mean", () => {
  const hours = (words: string) => hoursNamed(words).map((time) => time.map(short).join("/")).join(" ");
  const read: [string, string][] = [
    ["10:00 - 18:00", "=10:00/~22:00 =18:00"],
    ["0900 1700", "=09:00 =17:00"],
    ["10 tot 18 uur", "=10:00/~22:00 =18:00"],
    ["9 tot 5", "~09:00/~21:00 ~05:00/~17:00"],
    ["10u30", "=10:30/~22:30"],
    ["half zes", "~17:30/~05:30"],
    ["half 1", "~12:30/~00:30"],
    ["5pm to 11.30 p.m.", "=17:00 =23:30"],
    ["18-24u", "=18:00 =00:00"],
    ["17:00 tot 1 uur", "=17:00 =01:00/~13:00"],
    ["tot sluit", ""],
    ["om 14", "~14:00"],
    ["8 januari van 10 tot 18", "=10:00/~22:00 =18:00"],
    ["volgende week 10:00 - 18:00", "=10:00/~22:00 =18:00"],
    ["tot kwart over 5", ""],
    ["17,50 euro", ""],
  ];
  for (const [words, right] of read) assert.equal(hours(words), right, words);
  // Digits that mean something else. What says so was not copied.
  for (const source of ["€ 17.50", "tarief: 17.50", "17.50 euro", "17.50 per uur", "toestel 1730", "kamer 1015", "Voorbeeldkade 12"]) {
    const [digits] = /[\d.]+/.exec(source)!;
    assert.deepEqual(hoursNamed(digits, source, source.indexOf(digits)), [], source);
  }
});

test("how many people, and not a day, an hour or an amount", () => {
  const sure = (words: string, n: number) => numberNamed(words, n)?.sure;
  for (const words of ["2 koks", "2x commis", "twee koks", "two chefs", "aantal: 2", "2 koks van 10 tot 18"]) assert.equal(sure(words, 2), true, words);
  assert.equal(sure("één kok", 1), true);
  assert.equal(sure("een kok", 1), false);
  for (const words of ["2 of 3 koks", "twee à drie koks", "2-3 koks", "€ 2 per uur", "2 uur", "2:00", "12 koks", "2,5 kok"]) assert.equal(sure(words, 2), undefined, words);
  assert.equal(sure("een paar koks", 1), undefined);
  // Only next to people it is certain.
  assert.equal(sure("met 2 graag", 2), false);
  const inside = (words: string, n: number, source: string) => numberNamed(words, n, source, source.indexOf(words))?.sure;
  const other: [string, number, string][] = [
    ["12", 12, "een kok, kamer 12"],
    ["12", 12, "Voorbeeldkade 12, graag 2 koks"],
    ["3", 3, "een kok voor zaal 3"],
    ["12 personen", 12, "een kok voor een diner voor 12 personen"],
    ["12 gasten", 12, "12 gasten"],
    ["8", 8, "8 januari een kok"],
    ["12", 12, "tarief: 12, een kok"],
    ["3 koks", 3, "2 of 3 koks"],
    ["3 koks", 3, "2 - 3 koks"],
    ["2", 2, "2 - 3 koks"],
  ];
  for (const [words, n, source] of other) assert.equal(inside(words, n, source), undefined, source);
  for (const source of ["volgende week 2 koks", "10:00-18:00 - 2 koks", "vrijdag 8 - 2 koks", "nodig: -2 koks", "2 ervaren sous-chefs"]) {
    assert.equal(inside(source.slice(source.lastIndexOf("2")), 2, source), true, source);
  }
  assert.equal(sure("25 koks", 25), undefined);
});
