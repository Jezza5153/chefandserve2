/** The words on the pages about service staff, cities, events and permanent jobs. */
import "./site-stubs";

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Metadata } from "next";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ServicePageData } from "@/components/ServicePage";
import { expandOccurrences, MAX_OCCURRENCES } from "@/lib/recurrence";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";
import { publicPagePaths } from "./site-support";

const MINE = [
  "horeca-personeel-inhuren",
  "horeca-uitzendbureau-amsterdam",
  "horeca-personeel-den-haag",
  "horeca-personeel-rotterdam",
  "restaurant-personeel-inhuren",
  "bediening-inhuren",
  "catering-personeel-inhuren",
  "evenement-personeel-inhuren",
  "hospitality-recruitment",
];

type Page = { default: (props: object) => ReactNode | Promise<ReactNode>; metadata: Metadata };
const load = (path: string): Promise<Page> =>
  import(`../../src/app${path === "/" ? "" : path}/page`);

const words = (markup: string) =>
  markup
    .replace(/<script[^>]*>.*?<\/script>/gs, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .replace(/ ([.,:;?!’])/g, "$1")
    .trim();

/** What a page says itself, without the blocks that every service page shares. */
async function own(slug: string) {
  const { default: Page, metadata } = await load(`/${slug}`);
  const { data } = ((await Page({})) as ReactElement<{ data: ServicePageData }>).props;
  const markup = renderToStaticMarkup(
    <>
      {data.intro}
      {data.body}
    </>,
  );
  const faqs = data.faqs ?? [];
  const rest = [data.title, data.description, data.cta?.heading, data.cta?.body, data.faqHeading];
  const text = [...rest, words(markup), ...faqs.flatMap(({ q, a }) => [q, a])].join(" ");
  return { slug, metadata, data, markup, faqs, text };
}
const mine = Promise.all(MINE.map(own));

const everyPage = Promise.all(
  Object.keys(publicPages).map(async (path) => {
    const { default: Page, metadata } = await load(path);
    return { path, metadata, html: renderToStaticMarkup(await Page({})) };
  }),
);

test("no two public pages have the same title or description in a search result", async () => {
  for (const field of ["title", "description"] as const) {
    const seen = new Map<string, string>();
    for (const { path, metadata } of await everyPage) {
      const value = String(metadata[field] ?? "");
      if (!value) continue; // the home page takes the standard one from the layout
      assert.equal(seen.get(value), undefined, `${field} of ${path}: ${value}`);
      seen.set(value, path);
    }
  }
});

test("title and description fit in a search result", async () => {
  for (const { slug, metadata } of await mine) {
    const title = String(metadata.title);
    const description = String(metadata.description);
    assert.ok(title.length >= 30 && title.length <= 60, `${slug}: title of ${title.length}`);
    assert.ok(
      description.length >= 110 && description.length <= 155,
      `${slug}: description of ${description.length}`,
    );
  }
});

test("a question is answered on one page of the site", async () => {
  const seen = new Map<string, string>();
  for (const { path, html } of await everyPage) {
    for (const [, question] of html.matchAll(/<summary[^>]*><span[^>]*>(.*?)<\/span>/gs)) {
      const key = words(question!).toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();
      assert.equal(seen.get(key), undefined, `"${words(question!)}" on ${path}`);
      seen.set(key, path);
    }
  }
  assert.ok(seen.size > 30);
});

test("each page answers three to eight questions, each in a few whole sentences", async () => {
  for (const { slug, faqs } of await mine) {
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
  for (const { slug, text } of await mine) {
    // Where a fact comes from is said the same way everywhere.
    const list = text
      .replace(/, gelezen op 22 december 2026/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\d]+/gu, " ")
      .trim()
      .split(" ");
    for (let i = 0; i + RUN <= list.length; i++) {
      const run = list.slice(i, i + RUN).join(" ");
      const other = seen.get(run);
      assert.ok(!other || other === slug, `${slug} and ${other}: "${run}"`);
      seen.set(run, slug);
    }
  }
});

/** Nobody can show these, or they were wrong. */
const NEVER = [
  /200\s*\+|\b4[.,]?[05]00\b|\b120\+/,
  /\bABU\b|\bNBBU\b|\bSVH\b|gecertificeerd|keurmerk/i,
  /klanttevreden|klantbeoordeling|\baward|bekroond|prijswinnend/i,
  /volgens (het )?(CBS|UWV)|\d+% van de (horeca|restaurants)/i,
  /garantie|garandeer|gegarandeerd/i,
  /\bbeste\b|toonaangevend|exclusief|in de wereld van/i,
  /conform (de )?cao/i,
  /werkuren naar|binnen een uur contact|dezelfde dag\b/i,
];

test("the pages claim nothing that cannot be shown", async () => {
  for (const { slug, text, metadata } of await mine) {
    const all = `${text} ${String(metadata.title)}`;
    for (const claim of NEVER) assert.doesNotMatch(all, claim, slug);
    assert.doesNotMatch(all, /—/, `${slug}: no dash as decoration`);
  }
});

test("a price is one of the published starting prices", async () => {
  const published = Object.values(site.pricing) as number[];
  for (const { slug, data, text } of await mine) {
    for (const { name, pricePerHour } of data.offers ?? []) {
      assert.ok(pricePerHour && published.includes(pricePerHour), `${slug}: ${name}`);
    }
    assert.doesNotMatch(text, /€/, `${slug}: prices stand in the price tiles`);
  }
});

test("what the pages say about cancelling, hours and taking over is what the terms say", async () => {
  const { default: Terms } = await load("/algemene-voorwaarden");
  const terms = words(renderToStaticMarkup(await Terms({})));
  assert.match(terms, /meer dan 48 uur voor aanvang: kosteloos/);
  assert.match(terms, /tussen 48 en 24 uur voor aanvang: 50%/);
  assert.match(terms, /binnen 24 uur voor aanvang: 100%/);
  assert.match(terms, /bezwaar binnen 5 werkdagen/);
  assert.match(terms, /binnen 12 maanden na de eerste plaatsing/);
  assert.match(terms, /11\. Overname van Medewerker/);
  assert.match(terms, /4\. Totstandkoming van de overeenkomst/);

  const agency = (await mine).find(({ slug }) => slug === "horeca-uitzendbureau-amsterdam")!.text;
  assert.match(agency, /niets als het meer dan 48 uur voor de dienst is/);
  assert.match(agency, /48 en 24 uur betaalt u de helft van de geplande uren, binnen 24 uur alle/);
  assert.match(agency, /vijf werkdagen om bezwaar/);
  assert.match(agency, /twaalf maanden na de eerste plaatsing/);

  const fee = /vergoeding verschuldigd van € ([\d.]+),/.exec(terms)?.[1];
  assert.ok(fee, "the terms name the amount");
  const permanent = (await mine).find(({ slug }) => slug === "hospitality-recruitment")!.text;
  assert.ok(permanent.includes(`${fee} euro, zonder btw`), "the page names the amount of the terms");
});

const OFFICIAL = [
  "rijksoverheid.nl",
  "ondernemersplein.overheid.nl",
  "officielebekendmakingen.nl",
  "toelatinguitleenmarkt.nl",
  "nvwa.nl",
  "khn.nl",
];

test("a page that says what the law asks links to an official source and says when it was read", async () => {
  for (const { slug, text, markup } of await mine) {
    const sources = [...markup.matchAll(/ href="https:\/\/([^/"]+)/g)]
      .map(([, host]) => host!)
      .filter((host) => host !== "www.ns.nl"); // a timetable, not a rule
    for (const host of sources) {
      assert.ok(OFFICIAL.some((name) => host === name || host.endsWith(`.${name}`)), `${slug}: ${host}`);
    }
    const law = /\b(wet|wettelijke?|Wtta|boete|verplicht|11 uur rust|proeftijd|uw vergunning)\b/i.exec(text);
    if (law) assert.ok(sources.length > 0, `${slug}: "${law[0]}" without a source`);
    if (sources.length > 0) assert.match(text, /gelezen op 22 december 2026/i, slug);
  }
});

test("the number of repeats is the one the client portal allows", async () => {
  assert.equal(MAX_OCCURRENCES, 12);
  for (const slug of ["horeca-personeel-inhuren", "restaurant-personeel-inhuren"]) {
    const { text } = (await mine).find((page) => page.slug === slug)!;
    assert.match(text, /twaalf/, slug);
  }

  // The restaurant page: a fixed day from April up to September takes three requests.
  const saturdays = expandOccurrences("2027-04-03", "weekly", "2027-09-30", 60);
  assert.equal(Math.ceil(saturdays.length / MAX_OCCURRENCES), 3);
  const restaurant = (await mine).find(({ slug }) => slug === "restaurant-personeel-inhuren")!.text;
  assert.match(restaurant, /april tot en met september vult u het formulier dus drie keer in/);
});

test("the example for 120 guests says it is an example, and its sums are right", async () => {
  const { markup, text } = (await mine).find(({ slug }) => slug === "evenement-personeel-inhuren")!;
  assert.match(text, /Dit is een rekenvoorbeeld, geen echt evenement en geen offerte/);

  const rows = [...markup.matchAll(/<tr>(.*?)<\/tr>/gs)]
    .map(([, row]) => [...row!.matchAll(/<td>(.*?)<\/td>/gs)].map(([, cell]) => words(cell!)))
    .filter((cells) => cells.length === 3);
  const number = (value: string) => Number(value.replace(",", "."));
  const [total, ...team] = rows.reverse();
  let people = 0;
  let hours = 0;
  for (const [who, time, sum] of team) {
    const count = parseInt(who!, 10);
    const [from, to] = time!.split(" tot ").map((clock) => {
      const [h, m] = clock.split(".").map(Number);
      return h! + m! / 60;
    });
    const length = to! - from!;
    const pause = length > 10 ? 0.75 : length > 5.5 ? 0.5 : 0;
    assert.equal(number(sum!), count * (length - pause), who);
    people += count;
    hours += count * (length - pause);
  }
  assert.equal(parseInt(total![0]!, 10), people);
  assert.equal(number(total![2]!), hours);

  // Eight carry 120 plates in ten minutes: three plates a time, five times.
  const waiters = team
    .filter(([who]) => /bediening/.test(who!))
    .reduce((count, [who]) => count + parseInt(who!, 10), 0);
  assert.equal(Math.ceil(120 / (3 * 5)), waiters);
  assert.equal(Math.ceil(160 / (3 * 5)), 11);
});

test("each page sends the visitor on to other pages, and the overview to every page about staff", async () => {
  const links = (markup: string) => [...markup.matchAll(/ href="(\/[^"]*)"/g)].map((m) => m[1]!);
  for (const { slug, markup } of await mine) {
    const targets = links(markup);
    if (slug !== "hospitality-recruitment") assert.ok(targets.length > 0, slug);
    for (const target of targets) {
      assert.ok(publicPagePaths().includes(target), `${slug}: ${target}`);
      assert.notEqual(target, `/${slug}`, "a page does not send you to itself");
    }
  }
  const overview = links((await mine)[0]!.markup);
  for (const slug of MINE.slice(2)) assert.ok(overview.includes(`/${slug}`), slug);
});
