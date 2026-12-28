/** The words on the pages about cooks, kitchen and hotel staff, payroll and self-employed cooks. */
import "./site-stubs";

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { TrustBanner } from "@/components/TrustBanner";
import { legalSources } from "@/lib/legal-sources";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";
import { publicPagePaths } from "./site-support";

const SLUGS = [
  "chef-inhuren",
  "kok-inhuren-amsterdam",
  "premium-kok-inhuren-hotel-restaurant",
  "keuken-personeel-inhuren",
  "chef-inhuren-hotel-amsterdam",
  "hotel-personeel-inhuren",
  "payroll-chef-inhuren",
  "horeca-freelancer",
  "tijdelijk-horeca-personeel",
] as const;

type Page = { default: (props: object) => ReactNode | Promise<ReactNode>; metadata: Metadata };
const load = (path: string): Promise<Page> =>
  import(`../../src/app${path === "/" ? "" : path}/page`);

const words = (markup: string) =>
  markup
    .replace(/<script[^>]*>.*?<\/script>/gs, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/ ([.,:;?!’])/g, "$1")
    .trim();

/** The page without the strip that stands on every service page. */
const banner = renderToStaticMarkup(<TrustBanner />);
const pages = Promise.all(
  SLUGS.map(async (slug) => {
    const { default: Page, metadata } = await load(`/${slug}`);
    const html = renderToStaticMarkup(await Page({})).replace(banner, "");
    const faqs = [
      ...html.matchAll(/<summary[^>]*><span[^>]*>(.*?)<\/span>.*?<\/summary><div[^>]*>(.*?)<\/div>/gs),
    ].map(([, q, a]) => ({ q: words(q!), a: words(a!) }));
    return { slug, html, metadata, faqs, text: words(html) };
  }),
);
const page = async (slug: (typeof SLUGS)[number]) =>
  (await pages).find((one) => one.slug === slug)!;

const cells = (html: string, columns: number) =>
  [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)]
    .map(([, row]) => [...row!.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map(([, cell]) => words(cell!)))
    .filter((row) => row.length === columns);
const euros = (text: string) => [...text.matchAll(/€\s?(\d+)/g)].map(([, amount]) => Number(amount));

test("title and description fit in a search result", async () => {
  for (const { slug, metadata } of await pages) {
    const title = String(metadata.title);
    const description = String(metadata.description);
    assert.ok(title.length >= 30 && title.length <= 50, `${slug}: title of ${title.length}`);
    assert.ok(
      description.length >= 110 && description.length <= 155,
      `${slug}: description of ${description.length}`,
    );
  }
});

test("the line under the title is the one a search result shows", async () => {
  for (const { slug, html, metadata } of await pages) {
    const hero = html.slice(html.indexOf("</h1>"), html.indexOf("</section>"));
    assert.ok(words(hero).startsWith(String(metadata.description)), slug);
  }
});

test("each page answers three to eight questions, each in a few whole sentences", async () => {
  for (const { slug, faqs } of await pages) {
    assert.ok(faqs.length >= 3 && faqs.length <= 8, `${slug}: ${faqs.length} questions`);
    for (const { q, a } of faqs) {
      assert.match(q, /\?$/, slug);
      const sentences = a.match(/[.?!](?=\s|$)/g)?.length ?? 0;
      assert.ok(sentences >= 2 && sentences <= 5, `${slug}: ${sentences} sentences, "${q}"`);
    }
  }
});

test("no page repeats a passage of another", async () => {
  const RUN = 9;
  const seen = new Map<string, string>();
  for (const { slug, html } of await pages) {
    const blocks = [...html.matchAll(/<(p|li|td)(?: [^>]*)?>(.*?)<\/\1>/gs)].map(([, , text]) => words(text!));
    for (const block of blocks) {
      // One sentence says the same thing on purpose wherever a page explains the law.
      if (/voor het laatst gecontroleerd/.test(block)) continue;
      const list = block.toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim().split(" ");
      for (let i = 0; i + RUN <= list.length; i++) {
        const run = list.slice(i, i + RUN).join(" ");
        const other = seen.get(run);
        assert.ok(!other || other === slug, `${slug} and ${other}: "${run}"`);
        if (!/omvatten loonheffing|geen zzp administratie/.test(block.toLowerCase())) seen.set(run, slug);
      }
    }
  }
});

/** Nobody can show these, or they were wrong. */
const NEVER = [
  /200\s*\+|\b4[.,]?[05]00\b|\b120\+|10\+ jaar|20\+ jaar/,
  /\bABU\b|\bNBBU\b|\bSVH\b|HACCP-gecertificeerd/i,
  /klanttevreden|klantbeoordeling|\baward|bekroond|prijswinnend|marktleider/i,
  /garantie|garandeer|gegarandeerd/i,
  /\bbeste\b|toonaangevend|exclusief|in de wereld van/i,
  /conform (de )?cao/i,
  /neemt? .{0,30}risico .{0,20}over|wij dragen het|geen naheffing/i,
  /(vijf|5) jaar (terug|aan)/i,
  /binnen \d+(-\d+)? (uur|minuten) (inzetbaar|op locatie|leveren|contact)/i,
  /minimum 4 uur|vanaf 4 uur/i,
];

test("the pages claim nothing that cannot be shown", async () => {
  for (const { slug, text } of await pages) {
    for (const claim of NEVER) assert.doesNotMatch(text, claim, slug);
    assert.doesNotMatch(text, /—/, `${slug}: no dash as decoration`);
    // The law asks a quality mark of a lender; that is no word about this agency.
    if (slug !== "payroll-chef-inhuren") assert.doesNotMatch(text, /keurmerk/i, slug);
  }
});

test("an hourly price is one of the published starting prices", async () => {
  const published = Object.values(site.pricing) as number[];
  for (const { slug, html } of await pages) {
    for (const [, amount] of words(html).matchAll(/vanaf €\s?(\d+)(?= per uur)/g)) {
      assert.ok(published.includes(Number(amount)), `${slug}: €${amount}`);
    }
  }
});

test("the example of what an evening costs adds up, with the published prices", async () => {
  const { html, faqs } = await page("tijdelijk-horeca-personeel");
  const text = words(html);
  const [cook, waiters, total] = cells(html, 3);

  // 17.00 to 23.30 with half an hour of break, and twice 18.00 to 23.00.
  assert.match(text, /van 17\.00 tot 23\.30 uur en heeft een halfuur pauze: zes uur werk/);
  assert.match(text, /van 18\.00 tot 23\.00 uur/);
  assert.equal(cook![1], `6 uur, vanaf €${site.pricing.chefDePartie}`);
  assert.equal(waiters![1], `2 keer 5 uur, vanaf €${site.pricing.bediening}`);
  assert.deepEqual(euros(cook![2]!), [23.5 - 17 - 0.5].map((hours) => hours * site.pricing.chefDePartie));
  assert.deepEqual(euros(waiters![2]!), [2 * (23 - 18) * site.pricing.bediening]);
  assert.deepEqual(euros(total![2]!), [euros(cook![2]!)[0]! + euros(waiters![2]!)[0]!]);
  assert.equal(total![1], "excl. btw");

  // Cancelling as the terms have it.
  const { default: Terms } = await load("/algemene-voorwaarden");
  const terms = words(renderToStaticMarkup(await Terms({})));
  assert.match(terms, /6\. Annulering.*meer dan 48 uur.*kosteloos.*48 en 24 uur.*50%.*binnen 24 uur.*100%/);
  const answers = faqs.map(({ a }) => a).join(" ");
  assert.match(answers, /Meer dan 48 uur.*niets.*48 en 24 uur.*de helft.*binnen 24 uur het hele bedrag/);
});

test("the other sums on the pages are right", async () => {
  const { chefDePartie, commis, keukenhulp } = site.pricing;
  const cook = (await page("kok-inhuren-amsterdam")).text;
  assert.match(cook, new RegExp(`zit ${chefDePartie - commis} euro per uur.*zes uur is dat ${(chefDePartie - commis) * 6} euro`));

  const help = (await page("keuken-personeel-inhuren")).text;
  assert.match(help, new RegExp(`twee uur per avond.*€${chefDePartie * 2} voor in plaats van €${keukenhulp * 2}`));

  const alone = (await page("horeca-freelancer")).text;
  const [, price, rate] = /een kok (\d+) euro voor een avond .*? acht uur, dan is dat ([\d,]+) euro per uur/.exec(alone)!;
  assert.equal(Number(rate!.replace(",", ".")), Number(price) / 8);
  assert.ok(Number(price) / 8 <= 38, "under the limit on the first day");
  assert.match(alone, /Reken zonder btw, en haal eerst de kosten voor deze opdracht eraf/);
});

const OFFICIAL =
  /^https:\/\/(zoek\.officielebekendmakingen\.nl|www\.(rijksoverheid|belastingdienst|eerstekamer|kvk|nvwa|nlarbeidsinspectie|toelatinguitleenmarkt)\.nl|ondernemersplein\.overheid\.nl|open\.overheid\.nl|khn\.nl)\/./;
const outside = (html: string) => [...html.matchAll(/<a [^>]*href="(https?:[^"]*)"/g)].map((m) => m[1]!);
/** Words that mean a passage is about the law. */
const LAW =
  /Belastingdienst|Arbeidsinspectie|Rijksoverheid|\bKHN\b|\bKVK\b|\bNVWA\b|Wtta|Staatsblad|\bwet\b|verplicht|31 december 2026|1 januari 20\d\d/;

test("what a page says about the law links to the official source, with the day it was last read", async () => {
  const explains: string[] = [];
  for (const { slug, html } of await pages) {
    const sources = outside(html);
    for (const source of sources) assert.match(source, OFFICIAL, slug);

    // Chapter by chapter, without the questions: an answer holds no link.
    const body = html.slice(html.indexOf("</section>"), html.indexOf("<details"));
    for (const chapter of body.split(/(?=<h[23][ >])/)) {
      if (LAW.test(words(chapter))) assert.ok(outside(chapter).length, `${slug}: ${words(chapter).slice(0, 80)}`);
    }

    const read = [...html.matchAll(/<time dateTime="([\d-]+)">(.*?)<\/time>/gi)];
    assert.equal(read.length, sources.length ? 1 : 0, `${slug}: the day the sources were read`);
    if (!sources.length) continue;
    explains.push(slug);
    const [, day, shown] = read[0]!;
    assert.match(shown!, /^\d{1,2} [a-z]+ 20\d\d$/);
    assert.ok(day! <= publicPages[`/${slug}`], `${slug}: the page changed on or after ${day}`);
    assert.match(words(html), new RegExp(`voor het laatst gecontroleerd op ${shown}`));
  }
  for (const slug of ["payroll-chef-inhuren", "horeca-freelancer", "chef-inhuren-hotel-amsterdam"]) {
    assert.ok(explains.includes(slug), slug);
  }
});

test("the payroll guide says what stays with the hirer, and what changes on which day", async () => {
  const { html, text } = await page("payroll-chef-inhuren");
  assert.match(text, /welke arbeidsvoorwaarden uw eigen personeel heeft/);
  assert.match(text, /kan de Belastingdienst dat geld bij u halen/);
  assert.match(text, /in het openbare register/);
  assert.deepEqual(
    cells(html, 3).map(([day]) => day).filter((day) => /20\d\d/.test(day!)),
    ["31 december 2026", "1 januari 2027", "1 juli 2027", "1 januari 2028"],
  );
});

test("the payroll guide promises no hirer that paying into the blocked account is enough", async () => {
  const { html, text } = await page("payroll-chef-inhuren");
  assert.match(text, /drie voorwaarden, dan kan de Belastingdienst besluiten dat u niet aansprakelijk bent/);
  assert.doesNotMatch(text, /U sluit dat uit/);
  // The day of the work decides the percentage, and the lender has to be known as one.
  assert.match(text, /De dag van het werk telt, niet de datum op de factuur/);
  assert.match(text, /Tot en met 30 juni 2027 moet het een erkend keurmerk hebben .* Vanaf 1 juli 2027 moet het in het openbare register staan/);
  assert.ok(outside(html).includes(legalSources.hirerLiability));
});

test("the hirer checks the identity before the work starts and keeps a copy only when the law asks it", async () => {
  const { html, text, faqs } = await page("payroll-chef-inhuren");
  assert.match(text, /Voordat de chef begint, bekijkt u zijn originele identiteitsbewijs/);
  assert.match(text, /Een rijbewijs telt hier niet/);
  assert.equal(cells(html, 3).find(([subject]) => subject === "Identiteit")![2], "Controleert ook, voordat het werk begint");
  const copy = faqs.find(({ q }) => /kopie van het paspoort/.test(q))!;
  assert.match(copy.a, /^Meestal mag dat niet\..*Zwitserland, dan moet u wel een kopie bewaren/);
});

test("the freelancer guide says what the tax office may do from 2027, and sends a cook to the right page", async () => {
  const { html, text } = await page("horeca-freelancer");
  assert.match(text, /Op 1 januari 2027 eindigt de zogenoemde zachte landing/);
  assert.match(text, /Een naheffing en een vergrijpboete kunnen wel/);
  assert.ok(outside(html).includes(legalSources.enforcementFrom2027));
  // The ten features of an assignment stand on a page of their own.
  assert.match(html, /href="https:\/\/www\.kvk\.nl\/[^"]*10-kenmerken[^"]*"[^>]*>tien kenmerken/);
  assert.match(html, /href="\/work-with-us"/);
});

test("the hotel guide says in which ways a guest may find the allergens, and has the list kept right", async () => {
  const { text } = await page("chef-inhuren-hotel-amsterdam");
  assert.match(text, /met kaartjes, met een lijst, of met een bordje dat naar een medewerker verwijst/);
  assert.match(text, /spreek af dat hij het meldt als hij een ander product gebruikt/);
});

test("the pages call the portal by one name, and promise no more than its screens do", async () => {
  for (const { slug, text } of await pages) assert.doesNotMatch(text, /klantomgeving/, slug);
  const { text } = await page("chef-inhuren");
  assert.match(text, /U kunt daarop reageren voordat de dienst vaststaat/);
  assert.doesNotMatch(text, /dan zoeken wij verder/);
});

test("the guide about self-employed cooks gives both sides and the amount for each day", async () => {
  const { html, text } = await page("horeca-freelancer");
  assert.match(html, /<h2>Wanneer het kan<\/h2>/);
  assert.match(html, /<h2>Wanneer het meestal niet kan<\/h2>/);
  assert.match(text, /38 euro op 31 december 2026 en 39 euro vanaf 1 januari 2027/);
  assert.match(text, /Het gaat niet vanzelf/);
  // It explains a choice; it sells no self-employed cook.
  assert.doesNotMatch(html, /"@type":"(Service|Offer)"/);
});

test("the hotel guide treats breakfast, banqueting and the restaurant apart", async () => {
  const { html, text } = await page("chef-inhuren-hotel-amsterdam");
  const chapters = html.split("<h2").slice(1);
  for (const part of [/^>Ontbijt/, /^>Banqueting/, /^>À la carte/]) {
    const chapter = chapters.find((one) => part.test(one));
    assert.match(words(`<h2${chapter}`), /Wie u zoekt\..*Wat u regelt\./, String(part));
  }
  // Eleven hours after 23.30, and eight for the exception.
  assert.match(text, /23\.30 uur klaar .* 10\.30 uur, en bij die uitzondering om 7\.30 uur/);
});

test("each page sends the visitor on, never to itself", async () => {
  for (const { slug, html } of await pages) {
    const body = html.slice(html.indexOf("</section>"), html.lastIndexOf("<section"));
    const targets = [...body.matchAll(/<a [^>]*href="(\/[^"]*)"/g)].map((m) => m[1]!);
    assert.ok(targets.length > 0, slug);
    for (const target of targets) {
      assert.ok(publicPagePaths().includes(target), `${slug}: ${target}`);
      assert.notEqual(target, `/${slug}`);
    }
  }
});
