/** The words of the public pages: what a search result shows, the questions, and what stays off the site. */
import "./site-stubs";

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

type Page = { path: string; html: string; metadata: Metadata };

const pages: Promise<Page[]> = Promise.all(
  Object.keys(publicPages).map(async (path) => {
    const page = (await import(`../../src/app${path === "/" ? "" : path}/page`)) as {
      default: (props: object) => ReactNode | Promise<ReactNode>;
      metadata: Metadata;
    };
    return { path, html: renderToStaticMarkup(await page.default({})), metadata: page.metadata };
  }),
);
const pageAt = async (path: string) => (await pages).find((page) => page.path === path)!;

const decode = (text: string) =>
  text.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\u00a0/g, " ");
/** The words a visitor reads. The end of a paragraph, heading or cell ends the sentence too. */
const words = (html: string) =>
  decode(
    html
      .replace(/<script[^>]*>.*?<\/script>/gs, " ")
      .replace(/<\/(h\d|p|li|td|th|dt|dd|summary|details|div|a|button|blockquote)>/g, "\n")
      .replace(/<[^>]+>/g, " "),
  ).replace(/[ \t]+/g, " ");
const links = (html: string) => [...html.matchAll(/ href="([^"]*)"/g)].map((m) => m[1]!);
/** Without the quotation marks around it, so a quote is found again in running text. */
const sentences = (text: string) =>
  text
    .split(/(?<=[.?!]”?)\s+|\n+/)
    .map((sentence) => sentence.replace(/^[\s“]+|[\s”]+$/g, ""))
    .filter(Boolean);

/** The questions of a page with their answers, as a search engine reads them. */
function questions(html: string): { question: string; answer: string }[] {
  const graphs = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].flatMap(
    (m) => (JSON.parse(m[1]!) as { "@graph": Record<string, unknown>[] })["@graph"],
  );
  return graphs
    .filter((node) => node["@type"] === "FAQPage")
    .flatMap((node) => node.mainEntity as { name: string; acceptedAnswer: { text: string } }[])
    .map(({ name, acceptedAnswer }) => ({ question: name, answer: acceptedAnswer.text }));
}

test("every page has its own title and description, of a length a search result shows whole", async () => {
  const [titles, descriptions] = [new Map<string, string>(), new Map<string, string>()];
  const wrong: string[] = [];
  for (const { path, metadata } of await pages) {
    // Every title but the one of the home page gets our name behind it, which may be cut off.
    const title = String(metadata.title);
    const description = String(metadata.description ?? "");
    for (const [seen, value] of [[titles, title], [descriptions, description]] as const) {
      const other = seen.get(value.toLowerCase());
      if (other) wrong.push(`${path} and ${other} both say "${value}"`);
      seen.set(value.toLowerCase(), path);
    }
    // The layout puts our name behind every title, so the title itself leaves it out.
    if (path !== "/" && title.includes(site.name)) wrong.push(`${path}: names us twice, "${title}"`);
    if (title.length < 25 || title.length > 60) wrong.push(`${path}: title of ${title.length}, "${title}"`);
    if (description.length < 70 || description.length > 160) {
      wrong.push(`${path}: description of ${description.length}, "${description}"`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("a question is answered on one page only", async () => {
  const key = (question: string) => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const seen = new Map<string, string>();
  const twice: string[] = [];
  for (const { path, html } of await pages) {
    for (const { question } of questions(html)) {
      const other = seen.get(key(question));
      if (other) twice.push(`"${question}" on ${other} and ${path}`);
      seen.set(key(question), path);
    }
  }
  assert.deepEqual(twice, []);
});

test("a page with questions has three to eight, each with a full answer in a few sentences", async () => {
  const wrong: string[] = [];
  for (const { path, html } of await pages) {
    const list = questions(html);
    if (list.length && (list.length < 3 || list.length > 8)) wrong.push(`${path}: ${list.length} questions`);
    for (const { question, answer } of list) {
      const count = sentences(answer).length;
      if (count < 2 || count > 5) wrong.push(`${path}: ${count} sentences, "${question}"`);
    }
  }
  assert.deepEqual(wrong, []);
});

const COMPANY = [
  "/",
  "/our-offer",
  "/who-we-are",
  "/over-chef-and-serve-horeca-uitzendbureau-amsterdam",
  "/over-maarten",
  "/ik-ben-maarten-chef-and-serve",
  "/work-with-us",
  "/werken-als-chef-kok-tophotels-restaurants",
];
/** Without the strip with our strong points and the block that ends a page, which pages share. */
const ownPart = (html: string) =>
  html.slice(0, html.lastIndexOf("<section")).replace(/<div[^>]*role="complementary".*?<\/div>/gs, " ");

test("the company pages and the pages for chefs repeat no sentence of another page", async () => {
  const seen = new Map<string, string>();
  const twice: string[] = [];
  const others = (await pages).filter(({ path }) => !COMPANY.includes(path));
  for (const { path, html } of others) for (const line of sentences(words(html))) seen.set(line, path);
  for (const path of COMPANY) {
    const own = new Set(sentences(words(ownPart((await pageAt(path)).html))));
    for (const line of own) {
      // Both pages for chefs say when pay is discussed.
      if (line.split(" ").length < 8 || line === "We bespreken je uurloon in het eerste gesprek.") continue;
      if (seen.has(line)) twice.push(`"${line}" on ${seen.get(line)} and ${path}`);
      seen.set(line, path);
    }
  }
  assert.deepEqual(twice, []);
});

const FORBIDDEN = [
  /\b4\.000\b/,
  /\breviews?\b|klantbeoordeling|Trustpilot/i,
  /\bawards?\b|bekroond|prijswinn/i,
  /toonaangevend|marktleider/i,
  /conform (de )?(horeca-)?cao/i,
  /naheffing\w* (tot|over|van) (5|vijf) jaar/i,
  /opvolger van/i,
  /geen algoritme/i,
];

test("no page claims what we cannot show", async () => {
  const found: string[] = [];
  for (const { path, html, metadata } of await pages) {
    const all = [html, words(html), JSON.stringify(metadata)].join(" ");
    for (const claim of FORBIDDEN) if (claim.test(all)) found.push(`${path}: ${claim.exec(all)![0]}`);
  }
  assert.deepEqual(found, []);
});

test("the first screen of the home page says what we do, for whom and where, with the request button", async () => {
  const { html } = await pageAt("/");
  const first = html.slice(0, html.indexOf("<h2"));
  for (const word of ["Koks", "bediening", "hotel", "restaurant", "evenement", "Amsterdam"]) {
    assert.ok(words(first).includes(word), word);
  }
  assert.ok(links(first).includes(site.intake.client));
});

test("the worked example on the offer page follows from the hours and the lowest rate", async () => {
  const text = words((await pageAt("/our-offer")).html);
  const euros = (value: number) => `€ ${value.toFixed(2).replace(".", ",")}`;
  // 17.00 to 23.00, and home at 21.00, both with half an hour off.
  const [planned, short] = [5.5 * site.pricing.chefDePartie, 3.5 * site.pricing.chefDePartie];
  assert.match(text, /van 17\.00 tot 23\.00 uur, met een half uur pauze/);
  const outcome = (start: string) => text.slice(text.indexOf(start)).split("\n").slice(0, 4).join(" ");
  assert.ok(outcome("Het gaat zoals gepland").includes(euros(planned)));
  assert.ok(outcome("U zegt af").includes(`niets, ${euros(planned / 2)} of ${euros(planned)}`));
  assert.ok(outcome("Het is rustig").includes(euros(short)));
});

test("what a page says about our general terms is what the terms say", async () => {
  const terms = words((await pageAt("/algemene-voorwaarden")).html);
  const about: Record<string, RegExp> = {
    4: /overeenkomst|bevestigd/i,
    6: /afzeggen/i,
    10: /schade/i,
    11: /in (vaste )?dienst/i,
  };
  const topics: Record<string, string> = { 4: "Totstandkoming", 6: "Annulering", 10: "Aansprakelijkheid", 11: "Overname" };
  let cited = 0;
  for (const { path, html } of await pages) {
    for (const { 0: line, 1: number } of words(html).matchAll(/[^\n]*\bartikel (\d+) van onze[^\n]*/g)) {
      cited++;
      assert.match(line, about[number!] ?? /^$/, `${path}: article ${number}`);
      assert.match(terms, new RegExp(`\\n\\s*${number}\\. ${topics[number!]}`), `${path}: article ${number}`);
    }
  }
  assert.ok(cited);

  // The periods which the company pages repeat in words.
  assert.match(words((await pageAt("/our-offer")).html), /twaalf maanden na de eerste plaatsing/);
  assert.match(terms, /12 maanden na de eerste plaatsing/);
  assert.match(words((await pageAt("/who-we-are")).html), /binnen vijf werkdagen geen bezwaar/);
  assert.match(terms, /bezwaar binnen 5 werkdagen/);
});

test("a chef reads the steps in the order in which they come", async () => {
  const { html } = await pageAt("/work-with-us");
  const steps = words(/<ol.*?<\/ol>/s.exec(html)![0]);
  const order = [/meldt je aan/, /papieren/, /wanneer je kunt/, /voorstel/, /bevestigen/, /uren in/, /betaald/];
  const places = order.map((step) => steps.search(step));
  assert.ok(places.every((place, i) => place > (places[i - 1] ?? -1)), places.join());
});

test("the pages for chefs name no pay but say that it is agreed together", async () => {
  for (const path of ["/work-with-us", "/werken-als-chef-kok-tophotels-restaurants"]) {
    assert.match(words((await pageAt(path)).html), /salaris in overleg/, path);
  }
});

test("somebody who looks for work finds the way from the contact page and the sign-up page", async () => {
  for (const path of ["/contact-us", "/aanmelden"]) {
    const targets = links((await pageAt(path)).html);
    assert.ok(targets.includes(site.intake.chef), path);
    assert.ok(targets.includes("/work-with-us"), path);
  }
});

test("a phone number is written with spaces", async () => {
  for (const { path, html } of await pages) assert.doesNotMatch(words(html), /\+31\d{9}/, path);
});
