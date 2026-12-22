import "./site-stubs";

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { Metadata } from "next";
import { accumulateMetadata } from "next/dist/lib/metadata/resolve-metadata";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import ChefInhuren, { metadata as chefInhurenMetadata } from "@/app/chef-inhuren/page";
import HotelPage, { metadata as hotelMetadata } from "@/app/chef-inhuren-hotel-amsterdam/page";
import RecruitmentPage from "@/app/hospitality-recruitment/page";
import RootLayout, { metadata as siteMetadata } from "@/app/layout";
import NotFound from "@/app/not-found";
import HomePage from "@/app/page";
import { hotelPillarFaqs, homepageFaqs } from "@/lib/faqs";
import { navigation, site } from "@/lib/site";
import tailwind from "../../tailwind.config";
import { publicPagePaths } from "./site-support";

const render = (path: string, page: ReactNode = <p>De pagina</p>) =>
  renderToStaticMarkup(
    <PathnameContext.Provider value={path}>
      <RootLayout>{page}</RootLayout>
    </PathnameContext.Provider>,
  );

const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]!);
const text = (html: string) =>
  html
    .replace(/<script.*?<\/script>/gs, "")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&euro;/g, "€");

type Node = Record<string, unknown> & { "@type"?: string | string[]; "@id"?: string };
const structuredData = (html: string): Node[] =>
  [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].flatMap(
    (m) => (JSON.parse(m[1]!) as { "@graph": Node[] })["@graph"],
  );
const ofType = (nodes: Node[], type: string) =>
  nodes.filter((node) => [node["@type"]].flat().includes(type));
/** Every object in the data, however deep. */
function* everyObject(value: unknown): Generator<Node> {
  if (Array.isArray(value)) for (const item of value) yield* everyObject(item);
  else if (value && typeof value === "object") {
    yield value as Node;
    for (const item of Object.values(value)) yield* everyObject(item);
  }
}

test("every public page has one header, one main part, one footer and a way past the menu", async () => {
  // /aanvragen only sends the visitor on to the request form.
  for (const path of publicPagePaths().filter((path) => path !== "/aanvragen")) {
    const { default: Page } = await import(`../../src/app${path === "/" ? "" : path}/page`);
    const html = render(path, await Page({}));
    for (const part of ["header", "main", "footer", "h1"]) {
      assert.equal(count(html, new RegExp(`<${part}[ >]`, "g")), 1, `${path}: ${part}`);
    }
    assert.match(html, /<nav[^>]*aria-label="Hoofdmenu"/, path);
    assert.equal(links(html)[0], "#inhoud", `${path}: the first link skips the menu`);
    const main = /<main id="inhoud".*<\/main>/s.exec(html)?.[0] ?? "";
    assert.match(main, /<h1/, `${path}: the page is inside the main part`);
  }
});

test("the portals and login pages keep their own frame", () => {
  for (const path of [
    ...["/admin", "/admin/business/shifts", "/chef", "/chef/hours/1", "/client/week"],
    ...["/login", "/login/forgot-password", "/recover/password", "/verify", "/verify-2fa"],
  ]) {
    const html = render(path);
    assert.doesNotMatch(html, /Hoofdmenu|<footer|<main|ld\+json/, path);
    assert.match(html, /De pagina/, path);
  }
});

test("the menu on a phone holds everything the header has no room for", () => {
  const html = render("/");
  const menu = /<dialog[^>]*id="mobiel-menu".*?<\/dialog>/s.exec(html)?.[0] ?? "";
  assert.doesNotMatch(menu, /<dialog[^>]* open/, "closed at first");
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*aria-controls="mobiel-menu"/);
  assert.match(menu, /<button[^>]*aria-label="Menu sluiten"/);
  const wanted = [
    ...navigation.main.map((item) => item.href.replace(/\/$/, "")),
    ...["/login", site.intake.client, site.intake.chef, `tel:${site.phone}`],
  ];
  for (const href of wanted) assert.ok(links(menu).includes(href), href);
});

test("a link in the shell goes straight to a page that exists", () => {
  const pages = [...publicPagePaths(), "/login"];
  for (const href of links(render("/contact-us")).filter((link) => link.startsWith("/"))) {
    assert.ok(pages.includes(href), href);
  }
});

/** Contrast between two colours, by the WCAG formula. */
function contrast(a: number[], b: number[]): number {
  const light = (rgb: number[]) => {
    const [r, g, bl] = rgb.map((c) =>
      c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const ink = (tailwind.theme!.extend!.colors as { ink: Record<string, string> }).ink;

test("text in the shell and on a landing page is large and dark enough to read", () => {
  const html = render("/chef-inhuren", <ChefInhuren />);
  for (const [, size] of html.matchAll(/text-\[(\d+)px\]/g)) assert.ok(Number(size) >= 12);
  for (const [, shade] of html.matchAll(/(?<!:)\btext-ink-(\d+)/g)) {
    assert.ok(contrast(rgb(ink[shade!]!), [255, 255, 255]) >= 4.5, `ink-${shade} on white`);
  }
  for (const [, percent] of html.matchAll(/(?<!:)\btext-white\/(\d+)/g)) {
    const back = rgb(ink["900"]!);
    const front = back.map((c) => c + ((255 - c) * Number(percent)) / 100);
    assert.ok(contrast(front, back) >= 4.5, `white ${percent}% on the dark parts`);
  }
});

test("every answer the structured data gives is on the page, open or closed", () => {
  for (const [path, page, faqs] of [
    ["/", <HomePage key="a" />, homepageFaqs],
    ["/chef-inhuren-hotel-amsterdam", <HotelPage key="b" />, hotelPillarFaqs],
  ] as const) {
    const html = render(path, page);
    const [faqPage] = ofType(structuredData(html), "FAQPage");
    const answers = [...everyObject(faqPage)].filter((node) => node["@type"] === "Answer");
    assert.equal(answers.length, faqs.length);
    for (const answer of answers) {
      assert.ok(text(html).includes(String(answer.text)), `${path}: ${answer.text}`);
    }
    assert.equal(count(html, /<details/g), faqs.length);
  }
});

test("structured data says only what the site can back up", () => {
  for (const [path, page] of [
    ["/", <HomePage key="a" />],
    ["/chef-inhuren", <ChefInhuren key="b" />],
    ["/chef-inhuren-hotel-amsterdam", <HotelPage key="c" />],
    ["/hospitality-recruitment", <RecruitmentPage key="d" />],
  ] as const) {
    const html = render(path, page);
    const nodes = structuredData(html);
    const objects = [...everyObject(nodes)];
    const json = JSON.stringify(nodes);

    // Unproven, wrong, or said differently elsewhere.
    assert.doesNotMatch(json, /DBA 2026|groeiend/);
    assert.doesNotMatch(json, /rating|review|openingHours|hoursAvailable|numberOfEmployees/i);
    assert.doesNotMatch(json, /"(taxID|geo|alumniOf|employmentType|priceRange|availableLanguage)"/);

    const [company] = ofType(nodes, "EmploymentAgency");
    const address = company!.address as Record<string, string>;
    for (const fact of [address.streetAddress, address.postalCode, address.addressLocality]) {
      assert.ok(text(html).includes(fact!), `${path}: ${fact} is in the footer`);
    }
    assert.ok(text(html).includes(site.kvk));

    // A reference to something that is not on the page tells a search engine nothing.
    const known = new Set(objects.filter((o) => o["@type"]).map((o) => o["@id"]));
    for (const o of objects) {
      if (Object.keys(o).join() === "@id") assert.ok(known.has(o["@id"]), `${path}: ${o["@id"]}`);
    }

    // Prices are the ones the reader sees.
    for (const o of objects.filter((o) => "priceCurrency" in o)) {
      assert.ok(text(html).includes(`€${o.minPrice}`), `${path}: €${o.minPrice}`);
      assert.ok(!("price" in o), "a lowest price is not the price");
    }

    // Pictures and pages in the data exist.
    for (const [, own] of json.matchAll(new RegExp(`"${site.url}(/[^"#]*)"`, "g"))) {
      assert.ok(
        /\.\w+$/.test(own!)
          ? existsSync(`public${own}`) || existsSync(`src/app${own}`)
          : own === "/" || publicPagePaths().includes(own!),
        `${path}: ${own}`,
      );
    }
  }
});

test("recruitment is described as recruitment", () => {
  const nodes = structuredData(render("/hospitality-recruitment", <RecruitmentPage />));
  assert.equal(ofType(nodes, "Service")[0]!.serviceType, "Hospitality recruitment");
});

test("the logo in the structured data has its real size", () => {
  const [company] = ofType(structuredData(render("/")), "EmploymentAgency");
  const logo = company!.logo as { url: string; width: number; height: number };
  const file = readFileSync(`public${logo.url.slice(site.url.length)}`);
  assert.deepEqual([logo.width, logo.height], [file.readUInt32BE(16), file.readUInt32BE(20)]);
});

const shareImage = { url: "/opengraph-image.jpg", width: 1200, height: 630 };
/** What Next puts in the head of a page: from the root layout, its folder and the page. */
const head = (page: Metadata) =>
  accumulateMetadata(
    "/x",
    [
      [siteMetadata, { openGraph: [shareImage] }],
      [null, null],
      [page, null],
    ] as never,
    Promise.resolve("/x"),
    { trailingSlash: false, isStaticMetadataRouteFile: false } as never,
  );

test("a shared link shows the page itself, not the home page", async () => {
  const shared = await head(chefInhurenMetadata);
  assert.equal(shared.openGraph?.title?.absolute, `${chefInhurenMetadata.title} | ${site.name}`);
  assert.equal(shared.openGraph?.description, chefInhurenMetadata.description);
  assert.equal(shared.twitter?.title?.absolute, shared.openGraph?.title?.absolute);
  assert.equal(shared.openGraph?.url ?? null, null);
  assert.equal(String(shared.alternates?.canonical?.url), `${site.url}/chef-inhuren`);

  for (const { openGraph } of [shared, await head(hotelMetadata)]) {
    const [image] = [openGraph?.images ?? []].flat() as { url: string | URL }[];
    assert.equal(new URL(image!.url, site.url).pathname, shareImage.url);
  }
  assert.ok(existsSync(`src/app${shareImage.url}`));
});

test("a page without its own address does not claim to be the home page", async () => {
  const page = await head({ title: "Een pagina" });
  assert.equal(page.alternates?.canonical ?? null, null);
  assert.equal(page.alternates?.languages ?? null, null);
});

test("a wrong address gives a Dutch page with a way on", () => {
  const html = render("/bestaat-niet", <NotFound />);
  assert.match(html, /<main/);
  assert.match(text(html), /Deze pagina bestaat niet/);
  const main = /<main.*<\/main>/s.exec(html)![0];
  for (const href of ["/", site.intake.client, site.intake.chef, "/contact-us", "/login"]) {
    assert.ok(links(main).includes(href), href);
  }
  assert.ok(links(main).includes(`tel:${site.phone}`));
});

test("somebody who is logged in goes back to the own overview from a wrong address", () => {
  for (const [path, start] of [
    ["/chef/shifts/oud", "/chef"],
    ["/client/shifts/oud", "/client"],
    ["/admin/business/shifts/oud", "/admin"],
  ] as const) {
    assert.deepEqual(links(render(path, <NotFound />)), [start], path);
  }
});
