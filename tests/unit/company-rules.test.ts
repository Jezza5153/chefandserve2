/** The house rules say what the terms say, and an open rule never sounds like a decision. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import Terms from "@/app/algemene-voorwaarden/page";
import { tierForHoursUntilShift } from "@/lib/cancellation-severity";
import { clientCancellationPercent, COMPANY_RULES, companyRulesText, type CompanyRule } from "@/lib/company-rules";
import { site } from "@/lib/site";

const terms = renderToStaticMarkup(Terms()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const rules: CompanyRule[] = Object.values(COMPANY_RULES);
const numbers = (text: string): string[] => text.match(/\d+%?/g) ?? [];

test("the numbers are those of the published terms", () => {
  assert.match(terms, /meer dan 48 uur voor aanvang : kosteloos/);
  assert.match(terms, /tussen 48 en 24 uur voor aanvang : 50%/);
  assert.match(terms, /binnen 24 uur voor aanvang : 100%/);
  assert.match(COMPANY_RULES.clientCancels.text, /48 uur van tevoren kosteloos.*48 en 24 uur van tevoren 50%.*24 uur 100%/);
  assert.match(terms, /binnen 14 dagen na factuurdatum/);
  assert.match(COMPANY_RULES.payment.text, /Binnen 14 dagen na de factuurdatum/);
  assert.match(terms, /binnen 5 werkdagen/);
  assert.match(COMPANY_RULES.wrongHours.text, /binnen 5 werkdagen/);
});

test("the office reads who invoices a cancellation, also when the client was shown an amount", () => {
  const text = COMPANY_RULES.clientCancels.office;
  assert.doesNotMatch(text, /rekent dit niet uit/);
  assert.match(text, /factureert dit niet vanzelf.*bedrag te zien, dan staat dat bij het verzoek/);
});

test("a replacement is looked for and not promised, and hours nobody worked are free, as in the terms", () => {
  assert.match(terms, /binnen redelijke termijn een vervanger/);
  assert.match(terms, /Indien geen vervanger beschikbaar is, vervalt de/);
  assert.match(COMPANY_RULES.replacement.text, /garanderen het niet\. Niet geleverde uren hoeven niet te worden betaald/);
});

test("a published rule holds no number that the terms do not have", () => {
  const known = numbers(terms);
  for (const rule of rules.filter((r) => r.status === "published")) {
    assert.deepEqual(numbers(rule.text).filter((n) => !known.includes(n)), [], rule.topic);
  }
});

test("chef and client get the number and the address of the terms", () => {
  assert.ok(terms.includes(`${site.email} of telefoonnummer ${site.phoneDisplay}`));
  for (const who of ["client", "chef"] as const) {
    assert.ok(companyRulesText(who).includes(`Bel ${site.phoneDisplay} of mail ${site.email}.`), who);
  }
});

test("how short a shift may be is for the office to say", () => {
  assert.equal(COMPANY_RULES.minimumShift.status, "open");
  assert.doesNotMatch(terms, /minimaal \d+ uur|minstens \d+ uur/);
});

test("a chef who is ill calls when the shift starts within a day, as the portal asks", () => {
  assert.equal(tierForHoursUntilShift(23), "urgent");
  assert.equal(tierForHoursUntilShift(25), "caution");
  assert.match(COMPANY_RULES.sickChef.text, /Begint hij binnen een dag, bel dan ook meteen kantoor/);
});

test("what a client pays for cancelling, on both sides of each limit", () => {
  const start = new Date("2027-03-29T10:00:00Z");
  const ahead = (hours: number) => clientCancellationPercent(start, new Date(start.getTime() - hours * 3_600_000));
  assert.deepEqual([72, 48.01, 48, 24, 23.99, 0, -1].map(ahead), [0, 0, 50, 50, 100, 100, 100]);
});

test("an open rule holds no amount, percentage or term", () => {
  for (const rule of rules.filter((r) => r.status === "open")) {
    assert.doesNotMatch(`${rule.text} ${(rule.office ?? "").replace(/Artikel \d+/, "")}`, /\d|€|%/, rule.topic);
  }
});

test("an open rule does not tell chef or client what surely happens", () => {
  for (const rule of rules.filter((r) => r.status === "open" && r.audience.length > 0)) {
    const told = rule.text.split(/(?<=[.;])\s/).filter((sentence) => !/^(?:zeg|noem|geef) (?:niet|geen)/i.test(sentence));
    assert.doesNotMatch(told.join(" "), /\b(?:nooit|altijd|vanzelf|automatisch|zeker)\b/i, rule.topic);
  }
});

test("everybody hears their own rules, and only the office hears all", () => {
  const texts = { client: companyRulesText("client"), chef: companyRulesText("chef"), office: companyRulesText("office") };
  for (const rule of rules) {
    assert.ok(texts.office.includes(rule.text), rule.topic);
    for (const who of ["client", "chef"] as const) assert.equal(texts[who].includes(rule.text), rule.audience.includes(who), `${who}: ${rule.topic}`);
  }
  for (const rule of rules.filter((r) => r.office)) {
    assert.ok(texts.office.includes(`${rule.text} ${rule.office}`), rule.topic);
    assert.ok(!(texts.client + texts.chef).includes(rule.office!), rule.topic);
  }
  assert.doesNotMatch(texts.client + texts.chef, /tariefmarge|weggegeven/);
  for (const text of Object.values(texts)) assert.match(text, /Beloof nooit\n- dat een chef of vervanger zeker komt/);
});
