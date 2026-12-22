import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import loadCustomRoutes from "next/dist/lib/load-custom-routes";
import { modifyRouteRegex } from "next/dist/lib/redirect-status";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import {
  matchHas,
  prepareDestination,
} from "next/dist/shared/lib/router/utils/prepare-destination";

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { site } from "@/lib/site";
import nextConfig from "../../next.config";
import { appPaths, publicFilePaths, publicPagePaths } from "./site-support";

/** The rules as Next runs them, with the ones it adds by itself. */
const routes = loadCustomRoutes(nextConfig as never);

/** Follows an address through the redirects, the way the server does. */
async function visit(address: string): Promise<{ path: string; steps: number[] }> {
  const { redirects } = await routes;
  const steps: number[] = [];
  let path = address;
  next: for (;;) {
    assert.ok(steps.length < 5, `${address} never arrives`);
    for (const rule of redirects) {
      const internal = (rule as { internal?: boolean }).internal;
      const params = getPathMatch(rule.source, {
        strict: true,
        removeUnnamedParams: true,
        regexModifier: internal ? undefined : (regex) => modifyRouteRegex(regex, ["/_next"]),
      })(path);
      if (!params) continue;
      const { newUrl } = prepareDestination({
        appendParamsToQuery: false,
        destination: rule.destination,
        params,
        query: {},
      });
      assert.ok(newUrl.startsWith("/"), `${path} is sent to "${newUrl}", which is no address`);
      steps.push("permanent" in rule && rule.permanent ? 308 : 307);
      path = newUrl;
      continue next;
    }
    return { path, steps };
  }
}

const exists = (path: string) =>
  publicPagePaths().includes(path) ||
  path === "/sitemap.xml" ||
  (path !== "/" && existsSync(`public${path}`));

/** Pages of the old site. Each lived at /x/, at /nl/x/ and had a news feed. */
const oldPages = [
  "algemene-voorwaarden",
  "bediening-inhuren",
  "catering-personeel-inhuren",
  "chef-inhuren",
  "chef-inhuren-hotel-amsterdam",
  "contact-us",
  "evenement-personeel-inhuren",
  "horeca-freelancer",
  "horeca-personeel-den-haag",
  "horeca-personeel-inhuren",
  "horeca-personeel-rotterdam",
  "horeca-uitzendbureau-amsterdam",
  "hospitality-recruitment",
  "hotel-personeel-inhuren",
  "ik-ben-maarten-chef-and-serve",
  "keuken-personeel-inhuren",
  "kok-inhuren-amsterdam",
  "our-offer",
  "over-chef-and-serve-horeca-uitzendbureau-amsterdam",
  "over-maarten",
  "payroll-chef-inhuren",
  "premium-kok-inhuren-hotel-restaurant",
  "privacybeleid",
  "restaurant-personeel-inhuren",
  "tijdelijk-horeca-personeel",
  "werken-als-chef-kok-tophotels-restaurants",
  "who-we-are",
  "work-with-us",
];

const oldAddresses: Record<string, string> = {
  ...Object.fromEntries(
    oldPages.flatMap((page) => [
      [`/${page}/`, `/${page}`],
      [`/nl/${page}/`, `/${page}`],
      [`/${page}/feed/`, `/${page}`],
    ]),
  ),
  "/home-nl/": "/",
  "/nl/": "/",
  "/nl/home-nl/": "/",
  "/maarten-hogeveen-oprichter-chef-and-serve/": "/ik-ben-maarten-chef-and-serve",
  "/horecapersoneel-amsterdam/": "/horeca-personeel-inhuren",
  "/tijdelijk-personeel-horeca/": "/tijdelijk-horeca-personeel",
  "/category/uncategorized/": "/our-offer",
  "/author/maarten-hogeveen/": "/over-maarten",
  "/blog/": "/",
  "/blog/een-oud-bericht/": "/",
  "/index.php/": "/",
  "/index.php/contact-us/": "/contact-us",
  "/index.php/who-we-are/": "/who-we-are",
  "/feed/": "/",
  "/comments/feed/": "/",
  "/sitemap_index.xml": "/sitemap.xml",
  "/page-sitemap.xml": "/sitemap.xml",
  "/post-sitemap.xml": "/sitemap.xml",
  "/category-sitemap.xml": "/sitemap.xml",
  "/author-sitemap.xml": "/sitemap.xml",
  "/e-floating-buttons-sitemap.xml": "/sitemap.xml",
  "/wp-content/uploads/2025/10/CHEF-SERVE_LOGO.png": "/images/logo.png",
  "/wp-content/uploads/2025/10/CHEF-SERVE_LOGO.svg": "/images/logo.svg",
  "/wp-content/uploads/2026/04/logo.png.png": "/images/logo.png",
};

test("every address of the old site reaches its page in one permanent step", async () => {
  for (const [address, page] of Object.entries(oldAddresses)) {
    assert.deepEqual(await visit(address), { path: page, steps: [308] }, address);
    assert.ok(exists(page), `${address} ends at ${page}, which does not exist`);
  }
});

test("an old address works without the slash at the end too", async () => {
  for (const [address, page] of Object.entries(oldAddresses)) {
    const bare = address.replace(/\/$/, "");
    if (bare === page) continue;
    assert.deepEqual(await visit(bare), { path: page, steps: [308] }, bare);
  }
});

test("no redirect touches a page, a portal or a file that exists", async () => {
  const inUse = [
    ...appPaths().filter((path) => path !== "/aanvragen"),
    ...publicFilePaths(),
    ...["/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/opengraph-image.jpg"],
    "/_next/static/chunks/app/feed",
  ];
  for (const known of ["/", "/chef/hours/1", "/client/week", "/api/cron/rag-ingest", "/sw.js"]) {
    assert.ok(inUse.includes(known), known);
  }
  for (const path of inUse) assert.deepEqual(await visit(path), { path, steps: [] }, path);
});

test("search engines may list the real address and no other", async () => {
  const noindex = async (host: string) =>
    (await routes).headers.some(
      (rule) =>
        rule.headers.some((h) => h.key === "X-Robots-Tag" && h.value.includes("noindex")) &&
        matchHas({ headers: { host } } as never, {}, rule.has, rule.missing) !== false,
    );
  assert.equal(await noindex("chefandserve.nl"), false);
  assert.equal(await noindex("www.chefandserve.nl"), false);
  assert.equal(await noindex("chefandserve2.vercel.app"), true);
  assert.equal(await noindex("chefandserve2-git-x.vercel.app"), true);
  assert.equal(await noindex("app.chefandserve.nl"), true);
  assert.equal(await noindex("chefandserve.nl.example.com"), true);
  assert.equal(await noindex("localhost:3000"), true);
});

/** Reads the rules like a crawler: the longest rule that fits wins, "$" is the end. */
function mayFetch(crawler: string, path: string): boolean {
  const rules = [robots().rules].flat();
  const mine =
    rules.find((rule) => [rule.userAgent].flat().includes(crawler)) ??
    rules.find((rule) => [rule.userAgent].flat().includes("*"));
  assert.ok(mine);
  const longest = (list: string | string[] | undefined) =>
    Math.max(
      -1,
      ...[list ?? []]
        .flat()
        .filter((rule) =>
          rule.endsWith("$") ? path === rule.slice(0, -1) : path.startsWith(rule),
        )
        .map((rule) => rule.length),
    );
  return longest(mine.allow) >= longest(mine.disallow);
}

test("crawlers can fetch every public page with its styling and photos, not the portals", () => {
  for (const crawler of ["Googlebot", "GPTBot", "ClaudeBot", "PerplexityBot"]) {
    const open = [
      ...publicPagePaths(),
      "/_next/static/css/app.css",
      "/_next/image",
      "/images/logo.png",
      "/login", // carries its own noindex, which a crawler has to be able to read
    ];
    const closed = [
      ...["/admin", "/admin/business", "/chef", "/chef/hours", "/client", "/client/week"],
      "/api/health",
    ];
    for (const path of open) assert.equal(mayFetch(crawler, path), true, `${crawler} ${path}`);
    for (const path of closed) assert.equal(mayFetch(crawler, path), false, `${crawler} ${path}`);
  }
});

test("the sitemap lists exactly the pages that should be found", async () => {
  const drafts = ["/privacy-chef", "/privacy-klant"];
  const shouldBeFound: string[] = [];
  for (const path of publicPagePaths()) {
    if (!drafts.includes(path) && (await visit(path)).steps.length === 0) shouldBeFound.push(path);
  }
  const listed = sitemap().map((entry) => entry.url.slice(site.url.length));
  assert.deepEqual([...listed].sort(), shouldBeFound.sort());
  for (const page of ["/horeca-personeel-aanvragen", "/sollicitatie", "/aanmelden"]) {
    assert.ok(listed.includes(page), page);
  }
});

test("a page keeps its last-changed date until somebody changes it", (t) => {
  const today = new Date().toISOString().slice(0, 10);
  const before = sitemap();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 90 * 86_400_000 });
  assert.deepEqual(sitemap(), before);
  for (const { url, lastModified } of before) {
    assert.match(String(lastModified), /^\d{4}-\d{2}-\d{2}$/, url);
    assert.ok(String(lastModified) <= today, `${url} changed in the future`);
  }
});

test("the chef app keeps a copy of the portal, not of the public site", () => {
  let onFetch: (event: unknown) => void = () => undefined;
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL,
    caches: { open: async () => ({ put() {} }), match: async () => undefined },
    fetch: async () => new Response(),
    self: {
      location: { origin: site.url },
      addEventListener: (name: string, handler: typeof onFetch) => {
        if (name === "fetch") onFetch = handler;
      },
    },
  });
  const handled = (path: string) => {
    let answered = false;
    onFetch({
      request: { method: "GET", url: site.url + path },
      respondWith: () => (answered = true),
    });
    return answered;
  };
  assert.equal(handled("/chef"), true);
  assert.equal(handled("/chef/hours/1"), true);
  assert.equal(handled("/chef-inhuren"), false);
  assert.equal(handled("/chef-inhuren-hotel-amsterdam"), false);
});
