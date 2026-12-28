/** What the phone of a chef keeps for a kitchen without a signal, and when it forgets that. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { runInNewContext } from "node:vm";

import LoginPage from "@/app/(auth)/login/page";
import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import ChefLayout from "@/app/(chef)/layout";
import { ForgetKeptPages } from "@/components/chef/OfflineCopy";
import { forgetKeptPages } from "@/lib/kept-pages";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeClient, makeJob } from "../_support/factories";
import { login } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";

useDatabase();
afterEach(() => void delete (globalThis as { caches?: unknown }).caches);

const DAY = 24 * 3600_000;
type Answer = Response | { type: "opaqueredirect"; status: 0; ok: false } | Error;
const LOGIN = { type: "opaqueredirect", status: 0, ok: false } as const;
const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html" } });

/** A phone with public/sw.js on it. `net` is what the server answers; without an answer there is no connection. */
function phone() {
  const stores = new Map<string, Map<string, Response>>();
  const asked: string[] = [];
  const net = new Map<string, Answer>();
  /** What happens on the phone while the server is still busy with the answer. */
  const meanwhile = { happens: async () => {} };
  const full = (what: string | { url: string }) => new URL(typeof what === "string" ? what : what.url, site.url).href;
  const fetch = async (what: string | { url: string }) => {
    const { pathname, search } = new URL(full(what));
    asked.push(pathname + search);
    await meanwhile.happens();
    const answer = net.get(pathname + search);
    if (!answer || answer instanceof Error) throw answer ?? new TypeError("Failed to fetch");
    return answer instanceof Response ? answer.clone() : answer;
  };
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const files = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, files);
      return {
        keys: async () => [...files.keys()].map((url) => ({ url })),
        match: async (what: string | { url: string }) => files.get(full(what))?.clone(),
        delete: async (what: string | { url: string }) => files.delete(full(what)),
        put: async (what: string | { url: string }, res: Response) => void files.set(full(what), res),
        addAll: async (all: string[]) => {
          for (const one of all) files.set(full(one), (await fetch(one)) as Response);
        },
      };
    },
    match: async (what: string | { url: string }) => [...stores.values()].find((s) => s.has(full(what)))?.get(full(what))!.clone(),
  };

  const on: Record<string, (event: unknown) => void> = {};
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL, Response, caches, fetch,
    Date: { now: () => Date.now() },
    self: {
      location: { origin: site.url },
      clients: { claim: async () => undefined },
      skipWaiting: async () => undefined,
      addEventListener: (name: string, handler: (event: unknown) => void) => void (on[name] = handler),
    },
  });
  /** Tells the worker something and waits until it is done with it. */
  const tell = async (name: string, event: object = {}) => {
    const work: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    on[name]!({ ...event, waitUntil: (p: Promise<unknown>) => work.push(p), respondWith: (p: Promise<Response>) => (answer = p) });
    const res = await answer;
    await Promise.all(work);
    return res;
  };
  return {
    asked,
    net,
    meanwhile,
    stores,
    caches,
    install: async () => {
      for (const file of ["/chef-offline.html", "/icons/icon-192.png"]) net.set(file, html(`file ${file}`));
      await tell("install");
      await tell("activate");
    },
    /** The chef opens a page: the text of it, or undefined when the worker leaves it to the browser. */
    open: async (path: string, mode = "navigate") => {
      const res = await tell("fetch", { request: { method: "GET", mode, url: site.url + path } });
      return res && "text" in res ? res.text() : res;
    },
    keep: (path: string) => tell("message", { data: { keep: path, user: (login.session as { user: { id: string } }).user.id } }),
    /** The addresses of the pages that are kept. */
    pages: () =>
      [...stores].filter(([name]) => name.startsWith("cs-chef")).flatMap(([, files]) => [...files.keys()].map((url) => new URL(url).pathname)),
  };
}

/** The page of a shift as the server sends it to the phone. */
async function shiftPage(id: string, query: Record<string, string> = {}) {
  return show(
    await ChefShiftDetailPage({ params: Promise.resolve({ placementId: id }), searchParams: Promise.resolve(query) }),
    `/chef/shifts/${id}`,
  );
}

/** A chef with a shift of 31.50 an hour, and a phone that kept its page. */
async function kept() {
  const { user, chef } = await chefLogin();
  const job = await makeJob({
    shift: { location: "Dorpsstraat 1, Utrecht" },
    placement: { chefId: chef.id, chefRateCents: 3150, status: "confirmed" },
  });
  const path = `/chef/shifts/${job.placement.id}`;
  const it = phone();
  await it.install();
  it.net.set(path, html(await shiftPage(job.placement.id)));
  it.net.set(`${path}?offline=1`, html(await shiftPage(job.placement.id, { offline: "1" })));
  await it.keep(path);
  return { ...it, it, user, job, path };
}

test("a shift is there without a connection: day, place and phone number, without pay and without buttons", async () => {
  const { it, path, job } = await kept();
  assert.match(words(String(await it.open(path))), /31,50/);

  it.net.clear();
  const page = String(await it.open(path));
  assert.match(words(page), /Geen verbinding\. Dit is de stand van \w+ \d+ \w+, \d\d:\d\d\./);
  assert.match(page, /Dorpsstraat 1, Utrecht/);
  assert.ok(page.includes(job.client.companyName.replace("&", "&amp;")));
  assert.doesNotMatch(page, /31,50|28,00|45,00|€|<form|<button/);
  // Also after a link with something behind it.
  assert.equal(await it.open(`${path}?ok=signal`), page);
});

test("no other page is kept, and without a connection there is a page that says so", async () => {
  const { it, path, pages } = await kept();
  const others = ["/chef", "/chef/hours", "/chef/hours/1", "/chef/money", "/chef/earnings", "/chef/documenten", "/chef/profile", "/chef/shifts"];
  for (const other of others) {
    it.net.set(other, html(`online ${other}`));
    assert.equal(await it.open(other), `online ${other}`);
    await it.keep(other);
  }
  assert.deepEqual(pages(), [path]);
  assert.deepEqual(it.asked.filter((one) => one.endsWith("?offline=1")), [`${path}?offline=1`]);
  it.net.clear();
  for (const other of others) assert.equal(await it.open(other), "file /chef-offline.html", other);
  // What a page asks for in the background is left to the browser.
  assert.equal(await it.open("/chef/hours", "cors"), undefined);
  assert.equal(await it.open("/api/chef/arrival"), undefined);
});

test("a page that is gone goes from the phone, a server in trouble leaves the copy", async () => {
  const { it, path, pages } = await kept();
  it.net.set(`${path}?offline=1`, html("Er ging iets mis", 503));
  await it.keep(path);
  it.net.delete(`${path}?offline=1`);
  await it.keep(path);
  assert.deepEqual(pages(), [path]);
  it.net.set(`${path}?offline=1`, html("Deze pagina bestaat niet"));
  await it.keep(path);
  assert.deepEqual(pages(), []);

  const second = await kept();
  second.net.set(second.path, html("Deze pagina bestaat niet", 404));
  await second.open(second.path);
  assert.deepEqual(second.pages(), []);
});

test("a login that ran out wipes what was kept, on any page", async () => {
  for (const page of ["/chef", "/chef/hours"]) {
    const { it, pages } = await kept();
    it.net.set(page, LOGIN);
    await it.open(page);
    assert.deepEqual(pages(), [], page);
  }
  const { it, path, pages } = await kept();
  it.net.set(`${path}?offline=1`, LOGIN);
  await it.keep(path);
  assert.deepEqual(pages(), []);
});

test("a copy that is still on its way when the chef logs out is not kept", async () => {
  const { it, path, pages } = await kept();
  Object.assign(globalThis, { caches: it.caches });
  it.meanwhile.happens = () => forgetKeptPages();
  await it.keep(path);
  assert.deepEqual(pages(), []);
  it.meanwhile.happens = async () => {};
  await it.keep(path);
  assert.deepEqual(pages(), [path]);
});

test("a page asks for a copy for its own chef, not for the one who logged in after that", async () => {
  const { it, path, user, pages } = await kept();
  const theirs = it.net.get(`${path}?offline=1`) as Response;
  it.net.set(`${path}?offline=1`, html((await theirs.clone().text()).replaceAll(user.id, "somebody-else")));
  await it.keep(path);
  assert.deepEqual(pages(), []);
});

test("a copy is not shown when it is older than a login lasts", async (t) => {
  const { it, path, pages } = await kept();
  it.net.clear();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * DAY });
  assert.match(String(await it.open(path)), /Geen verbinding\. Dit is de stand/);
  t.mock.timers.setTime(Date.now() + 2 * DAY);
  assert.equal(await it.open(path), "file /chef-offline.html");
  assert.deepEqual(pages(), []);
});

test("the pages of one chef go when another chef uses the phone", async () => {
  const { it, stores } = await kept();
  const { user, chef } = await chefLogin();
  const { placement } = await makeJob({ placement: { chefId: chef.id } });
  const path = `/chef/shifts/${placement.id}`;
  it.net.set(`${path}?offline=1`, html(await shiftPage(placement.id, { offline: "1" })));
  await it.keep(path);
  assert.deepEqual([...stores.keys()].sort(), [`cs-chef-${user.id}`, "cs-files-v2"]);
  assert.deepEqual(it.pages(), [path]);
});

test("a phone that still has the first version loses everything that version kept", async () => {
  const it = phone();
  const old = await it.caches.open("cs-chef-v1");
  for (const page of ["/chef", "/chef/money", "/chef/documenten"]) await old.put(page, html("oude pagina"));
  await it.install();
  assert.deepEqual([...it.stores.keys()], ["cs-files-v2"]);
  assert.equal(await it.open("/chef/money"), "file /chef-offline.html");
});

test("a build file is kept once it arrived, and an error is not", async () => {
  const it = phone();
  await it.install();
  const file = "/_next/static/chunks/a.js";
  it.net.set(file, html("nog niet", 500));
  assert.equal(await it.open(file, "no-cors"), "nog niet");
  it.net.set(file, html("klaar"));
  assert.equal(await it.open(file, "no-cors"), "klaar");
  it.net.clear();
  assert.equal(await it.open(file, "no-cors"), "klaar");
});

test("only the chef of the shift gets a copy, not somebody who looks along", async () => {
  const { user, job } = await kept();
  assert.match(await shiftPage(job.placement.id, { offline: "1" }), new RegExp(`data-offline-copy="${user.id}"`));
  const session = login.session as { user: Record<string, unknown> };
  session.user.impersonator = { id: "admin", name: null };
  assert.doesNotMatch(await shiftPage(job.placement.id, { offline: "1" }), /data-offline-copy/);
});

/** The props of `ForgetKeptPages` on a page. */
function forgets(node: unknown): { exceptUserId?: string } | undefined {
  if (Array.isArray(node)) return node.map(forgets).find(Boolean);
  const element = node as { type?: unknown; props?: { children?: unknown; exceptUserId?: string } } | null;
  if (!element?.props) return undefined;
  return element.type === ForgetKeptPages ? element.props : forgets(element.props.children);
}

test("the login page forgets everybody, the portal everybody except the chef who is logged in", async () => {
  login.session = null;
  assert.deepEqual(forgets(await LoginPage({ searchParams: Promise.resolve({}) })), {});
  const { user } = await chefLogin();
  assert.equal(forgets(await ChefLayout({ children: null }))!.exceptUserId, user.id);
  (login.session as { user: Record<string, unknown> }).user.impersonator = { id: "admin", name: null };
  assert.equal(forgets(await ChefLayout({ children: null }))!.exceptUserId, undefined);
});

test("forgetting takes the pages and leaves the files, also those of the first version", async () => {
  await forgetKeptPages(); // A browser that keeps nothing.
  const { it, user } = await kept();
  Object.assign(globalThis, { caches: it.caches });
  await it.caches.open("cs-chef-v1");
  await forgetKeptPages(user.id);
  assert.deepEqual([...it.stores.keys()].sort(), [`cs-chef-${user.id}`, "cs-files-v2"]);
  await forgetKeptPages();
  assert.deepEqual([...it.stores.keys()], ["cs-files-v2"]);
});

test("the page without a connection gives the number of the office and the shifts that are kept, in both languages", async () => {
  const page = readFileSync("public/chef-offline.html", "utf8");
  assert.ok(page.includes(`href="tel:${site.phone}"`) && page.includes(site.phoneDisplay));
  assert.match(page, /Geen verbinding/);
  assert.match(page, /lang="en">No connection/);

  const client = await makeClient({ companyName: "Bistro 'De & Haan'" });
  const { user, chef } = await chefLogin();
  const { placement } = await makeJob({ shift: { clientId: client.id }, placement: { chefId: chef.id } });
  const it = phone();
  await it.install();
  const path = `/chef/shifts/${placement.id}`;
  it.net.set(`${path}?offline=1`, html(await shiftPage(placement.id, { offline: "1" })));
  await it.keep(path);
  assert.ok(it.stores.has(`cs-chef-${user.id}`));

  const links: { href?: string; textContent?: string }[] = [];
  const section = { hidden: true };
  const script = page.match(/<script>([\s\S]*?)<\/script>/)![1]!;
  runInNewContext(script, {
    URL, decodeURIComponent, caches: it.caches,
    document: {
      querySelector: () => ({ appendChild: () => ({ appendChild: (link: object) => links.push(link) }) }),
      createElement: () => ({}),
      getElementById: () => section,
    },
  });
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(section.hidden, false);
  assert.equal(links[0]!.href, path);
  assert.match(links[0]!.textContent!, /^\w+ \d+ \w+ \d{4}, \d\d:\d\d–\d\d:\d\d · Bistro 'De & Haan'$/);
});
