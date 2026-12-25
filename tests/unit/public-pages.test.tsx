/** What the public pages offer and claim. */
import "./site-stubs";

import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { PricingTiles } from "@/components/PricingTiles";
import { hotelPillarFaqs, payrollPillarFaqs } from "@/lib/faqs";
import { site } from "@/lib/site";

const HOME = "";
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
  "ik-ben-maarten-chef-and-serve",
  "over-chef-and-serve-horeca-uitzendbureau-amsterdam",
  "over-maarten",
  "who-we-are",
];

const REQUEST = "/horeca-personeel-aanvragen";
const SIGN_UP = "/sollicitatie";

async function html(slug: string): Promise<string> {
  const { default: Page } = await import(`../../src/app/${slug}/page`);
  return renderToStaticMarkup(<Page />);
}
const links = (markup: string) => [...markup.matchAll(/ href="([^"]*)"/g)].map((m) => m[1]!);
/** The words a visitor reads, without the structured data for search engines. */
const words = (markup: string) =>
  markup.replace(/<script[^>]*>.*?<\/script>/gs, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

for (const [form, slugs] of [
  [REQUEST, [HOME, ...SERVICE, ...ABOUT]],
  [SIGN_UP, CHEF],
] as const) {
  for (const slug of slugs) {
    test(`/${slug}: the form is one tap away near the top, and at the end with mail and phone`, async () => {
      const page = await html(slug);
      assert.ok(links(page.slice(0, page.indexOf("<h2"))).includes(form), "before the first chapter");
      const closing = links(page.slice(page.lastIndexOf("<section")));
      assert.deepEqual(closing, [form, `mailto:${site.email}`, `tel:${site.phone}`]);
    });
  }
}

for (const slug of [HOME, ...SERVICE]) {
  test(`/${slug}: a price is a starting price without VAT`, async () => {
    const text = words(await html(slug));
    if (/€\d/.test(text)) {
      assert.match(text, /vanaf/i);
      assert.match(text, /excl\. btw/);
    }
  });
}

test("a price tile says by itself that the price is a starting price without VAT", () => {
  const tile = (offer: { name: string; pricePerHour?: number }) =>
    words(renderToStaticMarkup(<PricingTiles offers={[offer]} />));
  assert.match(tile({ name: "Sous chef", pricePerHour: 45 }), /vanaf €45 per uur .*excl\. btw/);
  assert.doesNotMatch(tile({ name: "Bediening" }), /vanaf|btw|tarief /);
});

test("the home page gives its price range as starting prices without VAT", async () => {
  const guide = (await html(HOME)).split("<a ").find((link) => /€\d/.test(link))!;
  assert.match(words(guide), /vanaf €32\b.*vanaf €55\b.*excl\. btw/);
});

test("the home page sends who needs a chef to the request form, and who wants work to the chef page", async () => {
  const doors = (await html(HOME)).split(/(?=<a )/);
  const target = (question: RegExp) => links(doors.find((link) => question.test(words(link)))!)[0];
  assert.equal(target(/Op zoek naar een chef\?/), REQUEST);
  assert.equal(target(/Op zoek naar werk\?/), "/work-with-us");
});

for (const slug of CHEF) {
  test(`/${slug}: names no amount and sends no chef to the request form`, async () => {
    const page = await html(slug);
    assert.ok(!links(page).includes(REQUEST));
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
  for (const slug of [...SERVICE, ...CHEF, ...ABOUT, "contact-us", "aanmelden", "privacybeleid"]) {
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
  for (const slug of [HOME, ...SERVICE, ...CHEF, ...ABOUT, "contact-us", "aanmelden", "sollicitatie", "horeca-personeel-aanvragen"]) {
    const { default: Page, metadata } = await import(`../../src/app/${slug}/page`);
    const page = renderToStaticMarkup(await Page({}));
    // The page with its structured data, and the words without the tags in between.
    const all = [page, words(page), JSON.stringify(metadata)].join(" ");
    for (const claim of UNPROVEN) assert.doesNotMatch(all, claim, slug);
  }
  const shared = JSON.stringify([site, hotelPillarFaqs, payrollPillarFaqs]);
  for (const claim of UNPROVEN) assert.doesNotMatch(shared, claim);
});

test("the privacy statement names no visitor statistics, because there are none", async () => {
  const text = words(await html("privacybeleid"));
  assert.doesNotMatch(text, /Google Analytics|statistieken|website-analyse/);
  assert.match(text, /Analytische cookies gebruiken wij niet/);
});
