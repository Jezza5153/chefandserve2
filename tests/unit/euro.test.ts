/** What people type for an amount or a percentage, and what the app reads. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

import { MoneyInput } from "@/components/forms/Fields";
import { euroError, euroInputValue, parseEuroCents, parsePercentBps, percentError, type EuroProblem } from "@/lib/euro";
import { en } from "@/lib/i18n/dictionaries/en";
import { nl } from "@/lib/i18n/dictionaries/nl";

const NBSP = "\u00a0";
const NARROW = "\u202f";

const amounts: [typed: string, cents: number][] = [
  ["42", 4200], ["42,5", 4250], ["42,50", 4250], ["42.5", 4250], ["42.50", 4250],
  [",50", 50], [".50", 50], ["0,05", 5], ["0", 0], ["0,00", 0], ["007", 700],
  ["1250", 125000], ["1250,00", 125000], ["1250.00", 125000],
  ["1.250", 125000], ["1.250,00", 125000], ["1.250,5", 125050], ["1.250.000,50", 125000050], ["42.505", 4250500],
  ["1 250", 125000], ["1 250,00", 125000], [`1${NBSP}250`, 125000], [`1${NARROW}250,00`, 125000], ["1 250 000", 125000000],
  ["€ 42,50", 4250], ["€42,50", 4250], ["42,50 €", 4250], ["€ 1 250", 125000], [`€${NBSP}1.250,00`, 125000],
  ["  42,50  ", 4250], [`${NBSP}42,50\n`, 4250],
  ["50,-", 5000], ["€ 1.250,-", 125000], ["50,--", 5000],
  ["9.999.999,99", 999999999], ["9999999.99", 999999999],
];
for (const [typed, cents] of amounts) {
  test(`${JSON.stringify(typed)} is ${cents} cents`, () => assert.deepEqual(parseEuroCents(typed), { cents, error: null }));
}

const refused: [typed: string, why: EuroProblem][] = [
  ["abc", "not_a_number"], ["veertig", "not_a_number"], ["1e3", "not_a_number"], ["0x10", "not_a_number"],
  ["€", "not_a_number"], ["-", "not_a_number"], [",", "not_a_number"], [",-", "not_a_number"], ["+5", "not_a_number"],
  ["42,50 per uur", "not_a_number"], ["€ € 42", "not_a_number"], ["40-45", "not_a_number"], ["NaN", "not_a_number"], ["٤٢", "not_a_number"],
  ["42,505", "too_many_decimals"], ["1,250", "too_many_decimals"], ["42.5055", "too_many_decimals"], ["1250.500", "too_many_decimals"],
  ["0.500", "too_many_decimals"], ["1.250,505", "too_many_decimals"],
  ["1.25.0", "separators"], ["1.250.5", "separators"], ["1.2500,00", "separators"], ["1,250.00", "separators"], ["42,5,0", "separators"],
  ["42,", "separators"], ["42..5", "separators"], ["12 50", "separators"], ["1 250.000", "separators"], ["1.250 000", "separators"],
  ["-5", "negative"], ["-0", "negative"], ["€ -5", "negative"], ["- € 5", "negative"], ["\u22125,00", "negative"],
  ["10.000.000", "too_large"], ["9999999,999", "too_many_decimals"], ["99999999999999999999", "too_large"], ["1" + "0".repeat(400), "too_large"],
];
for (const [typed, why] of refused) {
  test(`${JSON.stringify(typed).slice(0, 40)} is refused: ${why}`, () => assert.deepEqual(parseEuroCents(typed), { cents: null, error: why }));
}

test("a very long text gets its answer at once", () => {
  const start = performance.now();
  for (const part of ["1", "1.111", "1 ", " ", "€", "-", "a"]) {
    const long = part.repeat(200_000) + "x";
    assert.equal(parseEuroCents(long).error, "not_a_number");
    assert.equal(parsePercentBps(long).error, "not_a_number");
    assert.equal(parsePercentBps(`5${long}%`).error, "not_a_number");
  }
  assert.ok(performance.now() - start < 2000);
});

test("nothing typed is no amount and no mistake", () => {
  for (const empty of ["", "   ", NBSP, "\n", null, undefined]) assert.deepEqual(parseEuroCents(empty), { cents: null, error: null });
});

test("below zero only where it is allowed", () => {
  for (const [typed, cents] of [["-5", -500], ["- 5,25", -525], ["€ -5", -500], ["-€ 5", -500], ["- € 1.250", -125000], ["\u22125", -500], ["\u20135", -500], ["5", 500]] as const) {
    assert.deepEqual(parseEuroCents(typed, { negative: true }), { cents, error: null }, typed);
  }
  assert.ok(Object.is(parseEuroCents("-0,00", { negative: true }).cents, 0), "no such thing as minus zero");
  assert.equal(parseEuroCents("-abc", { negative: true }).error, "not_a_number");
  assert.equal(parseEuroCents("--5", { negative: true }).error, "not_a_number");
  assert.equal(parseEuroCents("-10.000.000", { negative: true }).error, "too_large");
});

test("an amount in a field is read back as the same amount, to the cent", () => {
  assert.deepEqual([4250, 5, 0, 125000, -500, -5, 999999999].map(euroInputValue), ["42,50", "0,05", "0,00", "1250,00", "-5,00", "-0,05", "9999999,99"]);
  assert.deepEqual([euroInputValue(null), euroInputValue(undefined)], ["", ""]);
  for (let cents = -3000; cents <= 130000; cents += 7) {
    assert.equal(parseEuroCents(euroInputValue(cents), { negative: true }).cents, cents);
  }
});

test("a percentage in hundredths of a percent", () => {
  for (const [typed, bps] of [["12,5", 1250], ["12.5", 1250], ["12,50 %", 1250], ["50%", 5000], [`5,26${NBSP}%`, 526], ["0", 0], ["150", 15000], ["999,99", 99999]] as const) {
    assert.deepEqual(parsePercentBps(typed), { bps, error: null }, typed);
  }
  for (const [typed, error] of [
    ["%", "not_a_number"], ["veel", "not_a_number"], ["€ 5", "not_a_number"], ["-5", "negative"], ["12,555", "too_many_decimals"],
    ["1000", "too_large"], ["12.500", "too_large"], ["1.2.3", "separators"],
  ] as const) assert.deepEqual(parsePercentBps(typed), { bps: null, error }, typed);
  for (const empty of ["", "  ", null, undefined]) assert.deepEqual(parsePercentBps(empty), { bps: null, error: null });
});

test("every refusal has its own sentence, in both languages, and the example in it can be typed", () => {
  const codes = [...new Set(refused.map(([, why]) => why))].sort();
  for (const words of [nl.common.amountProblem, en.common.amountProblem]) {
    assert.deepEqual(Object.keys(words).sort(), codes);
    assert.equal(new Set(Object.values(words)).size, codes.length);
    for (const sentence of Object.values(words)) {
      const example = /like this: (.*)\.$|zo: (.*)\.$|as (\d+)\.$|of (\d+)\.$/.exec(sentence)?.slice(1).find(Boolean);
      if (example) assert.equal(parseEuroCents(example).error, null, example);
    }
  }
  for (const code of codes) {
    assert.equal(euroError(code), nl.common.amountProblem[code]);
    assert.match(percentError(code), /percentage/);
  }
});

test("the field takes a comma, shows the digits, and stands ready with the amount or with what was typed", () => {
  const html = (props: Parameters<typeof MoneyInput>[0]) => renderToStaticMarkup(createElement(MoneyInput, { name: "rate", ...props }));
  assert.match(html({ cents: 4250 }), /type="text"/);
  assert.match(html({ cents: 4250 }), /inputMode="decimal"/i);
  assert.match(html({ cents: 4250 }), /value="42,50"/);
  assert.match(html({ cents: null }), /value=""/);
  assert.match(html({ cents: 4250, defaultValue: "42,505" }), /value="42,505"/);
  assert.match(html({ inputMode: "text" }), /inputMode="text"/i);
  // The same look as every other field, also with a class of its own.
  assert.match(html({ className: "max-w-32" }), /class="min-h-11 w-full [^"]*max-w-32"/);
});
