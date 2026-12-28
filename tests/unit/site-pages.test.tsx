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
import RecruitmentPage from "@/app/hospitality-recruitment/page";
import RootLayout, { metadata as siteMetadata } from "@/app/layout";
import NotFound from "@/app/not-found";
import HomePage from "@/app/page";
import { publicPages } from "@/lib/seo-pages";
import { navigation, site } from "@/lib/site";
import tailwind from "../../tailwind.config";
import { contrast, seenText } from "./site-styles";
import { appPaths, publicPagePaths, visit } from "./site-support";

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

/** Every public page as a visitor gets it, with what it tells search engines. */
const pages = Promise.all(
  publicPagePaths().map(async (path) => {
    const page = (await import(`../../src/app${path === "/" ? "" : path}/page`)) as {
      default: (props: object) => ReactNode | Promise<ReactNode>;
      metadata: Metadata;
    };
    return { path, html: render(path, await page.default({})), metadata: page.metadata };
  }),
);

test("every public page has one header, one main part, one footer and a way past the menu", async () => {
  for (const { path, html } of await pages) {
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
    ...navigation.main.map((item) => item.href),
    ...["/login", site.intake.client, site.intake.chef, `tel:${site.phone}`],
  ];
  for (const href of wanted) assert.ok(links(menu).includes(href), href);
});

/** The path of an address on this site, or `null` for another site, mail and phone. */
function ownPath(address: string): string | null {
  const url = new URL(address, site.url);
  return url.origin === new URL(site.url).origin ? url.pathname : null;
}

test("every address on a public page goes straight to something that exists", async () => {
  const exists = (path: string) =>
    appPaths().includes(path) || existsSync(`public${path}`) || existsSync(`src/app${path}`);
  const foundOn = new Map<string, string>();
  for (const { path, html, metadata } of await pages) {
    const { alternates, openGraph } = await head(metadata);
    if (path in publicPages) assert.equal(ownPath(String(alternates?.canonical?.url)), path);
    const addresses = [
      ...links(html).filter((link) => !link.startsWith("#")),
      ...[alternates?.canonical?.url, openGraph?.url].filter(Boolean).map(String),
      ...[...JSON.stringify(structuredData(html)).matchAll(/"(https?:[^"]*)"/g)].map((m) => m[1]!),
    ];
    for (const address of addresses) {
      const target = ownPath(address);
      if (target !== null) foundOn.set(target, path);
    }
  }
  for (const [target, path] of foundOn) {
    assert.deepEqual(await visit(target), { path: target, steps: [] }, `on ${path}`);
    assert.ok(exists(target), `${target} on ${path} does not exist`);
  }
});

test("a visitor can click from the home page to every page a search engine knows", async () => {
  const linked = new Map((await pages).map(({ path, html }) => [path, links(html)]));
  const found = new Set(["/"]);
  for (const path of found) {
    for (const link of linked.get(path) ?? []) {
      const target = ownPath(link);
      if (target !== null) found.add(target);
    }
  }
  assert.deepEqual(Object.keys(publicPages).filter((path) => !found.has(path)), []);
});

test("search engines leave out the drafts and nothing else", async () => {
  for (const { path, metadata } of await pages) {
    const hidden = String((await head(metadata)).robots?.basic ?? "").includes("noindex");
    assert.equal(hidden, !(path in publicPages), path);
  }
});

test("the founder is described once on a page", async () => {
  for (const { path, html } of await pages) {
    assert.equal(ofType([...everyObject(structuredData(html))], "Person").length, 1, path);
  }
});

test("structured data gives the date the page really changed", async () => {
  const dated: string[] = [];
  for (const { path, html } of await pages) {
    for (const node of structuredData(html).filter((node) => node.dateModified)) {
      assert.equal(node.dateModified, publicPages[path as keyof typeof publicPages], path);
      dated.push(path);
    }
  }
  for (const path of ["/over-maarten", "/payroll-chef-inhuren"]) assert.ok(dated.includes(path));
});

test("all text on a public page is large enough and stands out from its background", async () => {
  const texts = await seenText(await pages);
  assert.deepEqual([...new Set(texts.map(({ path }) => path))], publicPagePaths());
  for (const { path, words, size, contrast } of texts) {
    assert.ok(size >= 12, `${path}: ${size} px, "${words}"`);
    assert.ok(contrast >= 4.5, `${path}: contrast ${contrast.toFixed(1)}, "${words}"`);
  }
});

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const palette = tailwind.theme!.extend!.colors as unknown as Record<string, Record<string, string>>;
/** `burgundy`, `ink-900` or `black` as numbers. */
function colour(name: string): number[] {
  if (name === "black") return [0, 0, 0];
  const [family, shade = "DEFAULT"] = name.split("-") as [string, string?];
  return rgb(palette[family]![shade]!);
}
const mix = (top: number[], share: number, under: number[]) =>
  under.map((c, i) => c + (top[i]! - c) * share);

test("text over a photo or video can be read, however light the picture is", () => {
  const html = render("/", <HomePage />) + render("/chef-inhuren", <ChefInhuren />);
  const blocks = [
    ...html.matchAll(/<(section|a) [^>]*class="([^"]*\bbg-(ink-900|burgundy)\b[^"]*|group relative[^"]*)"[^>]*>.*?<\/\1>/gs),
  ].filter(([block]) => /bg-gradient-to-/.test(block));
  assert.equal(blocks.length, 6, "two heroes, two doorways, two guides");
  for (const [block, tag, , back] of blocks) {
    // How far up from the bottom the grey text can start. The doorways hold a title and one line.
    const start = tag === "section" || back ? 0.75 : 0.5;
    const [, direction, ...stops] = /bg-gradient-to-([tb]) from-(\S+) via-(\S+) to-([^\s"]+)/.exec(block)!;
    const [from, via, to] = stops.map((stop) => {
      const [name, percent = "100"] = stop.split("/") as [string, string?];
      return name === "transparent" ? { share: 0 } : { name, share: Number(percent) / 100 };
    });
    const along = direction === "t" ? start : 1 - start;
    const share =
      along < 0.5
        ? from!.share + (via!.share - from!.share) * along * 2
        : via!.share + (to!.share - via!.share) * (along * 2 - 1);
    const photo = Number(/group-hover:opacity-(\d+)/.exec(block)?.[1] ?? 100) / 100;
    const picture = mix([255, 255, 255], photo, colour(back ?? "ink-900"));
    const behind = mix(colour(from!.name ?? "black"), share, picture);
    for (const [, percent = "100"] of block.matchAll(/(?<!:)\btext-white(?:\/(\d+))?/g)) {
      const front = mix([255, 255, 255], Number(percent) / 100, behind);
      assert.ok(contrast(front, behind) >= 4.5, `white ${percent}% on ${stops.join(" ")}`);
    }
    assert.doesNotMatch(block, /(?<!:)\btext-cream/, "cream is too dark for small text on a photo");
  }
});

test("every answer the structured data gives is on the page, open or closed", async () => {
  const withQuestions: string[] = [];
  for (const { path, html } of await pages) {
    const lists = ofType(structuredData(html), "FAQPage");
    const answers = [...everyObject(lists)].filter((node) => node["@type"] === "Answer");
    for (const answer of answers) {
      assert.ok(text(html).includes(String(answer.text)), `${path}: ${answer.text}`);
    }
    assert.ok(lists.length <= 1, path);
    assert.equal(count(html, /<details/g), answers.length, path);
    if (answers.length) withQuestions.push(path);
  }
  for (const path of ["/", "/chef-inhuren-hotel-amsterdam", "/payroll-chef-inhuren"]) {
    assert.ok(withQuestions.includes(path), path);
  }
});

test("structured data says only what the site can back up", async () => {
  for (const { path, html } of await pages) {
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

    // Prices are the ones the reader sees: from this amount, without VAT.
    for (const o of objects.filter((o) => "priceCurrency" in o)) {
      assert.ok(text(html).includes(`€${o.minPrice}`), `${path}: €${o.minPrice}`);
      assert.ok(!("price" in o), "a lowest price is not the price");
      assert.equal(o.valueAddedTaxIncluded, false, path);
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

  for (const { path, metadata } of await pages) {
    const { openGraph } = await head(metadata);
    assert.equal(openGraph?.siteName, site.name, path);
    const [image] = [openGraph?.images ?? []].flat() as { url: string | URL }[];
    assert.ok(image, `${path}: a shared link has a picture`);
    assert.equal(new URL(image.url, site.url).pathname, shareImage.url);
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
