/** What the public pages offer and claim. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ComparisonTable, standardComparisonRows } from "@/components/ComparisonTable";
import { HotelPillarLink } from "@/components/ServicePage";
import { TrustBanner } from "@/components/TrustBanner";
import { homepageFaqs, hotelPillarFaqs, payrollPillarFaqs } from "@/lib/faqs";

const SERVICE = [
  "bediening-inhuren",
  "catering-personeel-inhuren",
  "chef-inhuren",
  "chef-inhuren-hotel-amsterdam",
  "evenement-personeel-inhuren",
  "horeca-freelancer",
  "horeca-personeel-den-haag",
  "horeca-personeel-inhuren",
  "horeca-personeel-rotterdam",
  "horeca-uitzendbureau-amsterdam",
  "hospitality-recruitment",
  "hotel-personeel-inhuren",
  "keuken-personeel-inhuren",
  "kok-inhuren-amsterdam",
  "our-offer",
  "payroll-chef-inhuren",
  "premium-kok-inhuren-hotel-restaurant",
  "restaurant-personeel-inhuren",
  "tijdelijk-horeca-personeel",
];
const CHEF = ["werken-als-chef-kok-tophotels-restaurants", "work-with-us"];
const ABOUT = [
  "contact-us",
  "ik-ben-maarten-chef-and-serve",
  "over-chef-and-serve-horeca-uitzendbureau-amsterdam",
  "over-maarten",
  "who-we-are",
];

const REQUEST = 'href="/horeca-personeel-aanvragen"';
const SIGN_UP = 'href="/sollicitatie"';

async function html(slug: string): Promise<string> {
  const { default: Page } = await import(`../../src/app/${slug}/page`);
  return renderToStaticMarkup(<Page />);
}
/** The words a visitor reads, without the structured data for search engines. */
const words = (markup: string) =>
  markup.replace(/<script[^>]*>.*?<\/script>/gs, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

for (const slug of SERVICE) {
  test(`${slug}: the request form is one tap away, near the top and at the end`, async () => {
    const page = await html(slug);
    const firstChapter = page.indexOf("<h2");
    assert.ok(page.slice(0, firstChapter).includes(REQUEST), "no link before the first chapter");
    assert.ok(page.slice(page.lastIndexOf("<section")).includes(REQUEST), "no link in the last section");
  });

  test(`${slug}: a price is a starting price without VAT`, async () => {
    const text = words(await html(slug));
    if (/€\d/.test(text)) {
      assert.match(text, /vanaf/i);
      assert.match(text, /excl\. btw/);
    }
  });
}

for (const slug of CHEF) {
  test(`${slug}: leads chefs to the sign-up form and names no amount`, async () => {
    const page = await html(slug);
    assert.ok(page.slice(0, page.indexOf("<h2")).includes(SIGN_UP));
    assert.ok(page.slice(page.lastIndexOf("<section")).includes(SIGN_UP));
    assert.ok(!page.includes(REQUEST));
    assert.doesNotMatch(page, /inhuren|€|marktconform|\bcao\b/i);
    assert.match(page, /uurloon in het eerste gesprek/);
  });
}

test("aanmelden: a chef reads no client price as pay", async () => {
  const text = words(await html("aanmelden"));
  assert.doesNotMatch(text, /€|marktconform|goede tarieven/);
  assert.match(text, /We bespreken je uurloon in het eerste gesprek/);
});

test("no page addresses the reader with both u and je", async () => {
  for (const slug of [...SERVICE, ...CHEF, ...ABOUT, "aanmelden", "privacybeleid"]) {
    const text = words(await html(slug));
    const formal = /\b(u|uw)\b/i.exec(text);
    const informal = /\b(je|jij|jou|jouw)\b/i.exec(text);
    assert.ok(!(formal && informal), `${slug}: "${formal?.[0]}" and "${informal?.[0]}"`);
  }
});

/** What a page may say only once the office can show it, or never. */
const UNPROVEN = [
  /maart 2026/,
  /Wet DBA\s+2026/,
  /terugwerkende kracht/,
  /\bSNA\b|NEN 4400/,
  /wekelijks\s+groeiend|50 nieuwe|per week toegevoegd/,
  /kregen\s+naheffingen/,
  /vervanging\s+(is\s+)?onze\s+verantwoordelijkheid/,
  /horeca-cao|toeslag\s+gefactureerd/,
  /Pillar/,
];

test("the public pages promise no certificate, growth, fixed surcharge or replacement, and no year in a law", async () => {
  // These blocks are shared with the home page and are looked after there.
  const shared = [
    <TrustBanner key="t" />,
    <HotelPillarLink key="h" />,
    <ComparisonTable key="c" rows={standardComparisonRows} />,
  ].map((block) => renderToStaticMarkup(block));
  for (const slug of [...SERVICE, ...CHEF, ...ABOUT]) {
    const { metadata } = await import(`../../src/app/${slug}/page`);
    const page = words(shared.reduce((left, block) => left.replaceAll(block, ""), await html(slug)));
    for (const claim of UNPROVEN) assert.doesNotMatch(`${metadata.description} ${page}`, claim, slug);
  }
  const answers = JSON.stringify([homepageFaqs, hotelPillarFaqs, payrollPillarFaqs]);
  for (const claim of UNPROVEN) assert.doesNotMatch(answers, claim);
});

test("the privacy statement names no visitor statistics, because there are none", async () => {
  const text = words(await html("privacybeleid"));
  assert.doesNotMatch(text, /Google Analytics|statistieken|website-analyse/);
  assert.match(text, /Analytische cookies gebruiken wij niet/);
});
