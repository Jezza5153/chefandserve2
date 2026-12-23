/*
 * The service worker of the chef portal: what a phone keeps for a kitchen without a signal, and push
 * messages. A static file without a build step.
 *
 * - Build files and icons come from the phone once they are there.
 * - Pages come from the network. Only the page of a shift is kept, in the version without pay and
 *   without buttons (`?offline=1`). Without a connection the chef sees that copy, else
 *   /chef-offline.html, which lists the shifts that are kept.
 * - Each chef has a store of his own, "cs-chef-<user id>". It is emptied when somebody logs out
 *   (src/lib/kept-pages.ts), when the server sends the phone to the login page and when another chef
 *   logs in.
 */
const FILES = "cs-files-v2";
/** The start of the name of a store with pages. src/lib/kept-pages.ts uses the same. */
const PAGES = "cs-chef-";
const OFFLINE_PAGE = "/chef-offline.html";
const SHIFT_PAGE = /^\/chef\/shifts\/[^/]+$/;
/** Without a visit a login ends after a week. A copy does not live longer than that. */
const KEEP_FOR = 7 * 24 * 60 * 60 * 1000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(FILES)
      .then((files) => files.addAll([OFFLINE_PAGE, "/icons/icon-192.png"]))
      .then(() => self.skipWaiting()),
  );
});

// Whatever an earlier version kept goes, pages included.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== FILES).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(buildFile(event));
    return;
  }

  // The scope "/chef" also covers /chef-inhuren, a public page: leave that alone.
  const inPortal = url.pathname === "/chef" || url.pathname.startsWith("/chef/");
  if (inPortal && req.mode === "navigate") event.respondWith(page(event, url.pathname));
});

/** The page of a shift asks to be kept: {"keep": "/chef/shifts/<id>", "user": "<user id>"}. */
self.addEventListener("message", (event) => {
  const { keep: path, user } = event.data || {};
  if (typeof path !== "string" || !SHIFT_PAGE.test(path) || !user) return;
  // No answer from the network: the copy that is there stays.
  event.waitUntil(keep(path, user).catch(() => {}));
});

async function buildFile(event) {
  const kept = await caches.match(event.request);
  if (kept) return kept;
  const res = await fetch(event.request);
  if (res.ok) {
    const copy = res.clone();
    event.waitUntil(caches.open(FILES).then((files) => files.put(event.request, copy)));
  }
  return res;
}

async function page(event, path) {
  let res;
  try {
    res = await fetch(event.request);
  } catch (_) {
    return (await keptPage(path)) || (await caches.match(OFFLINE_PAGE)) || Response.error();
  }
  // Only somebody who is no longer logged in gets sent elsewhere.
  if (res.type === "opaqueredirect" || res.redirected) await forget();
  else if (res.status === 404) await drop(path);
  return res;
}

const storesOfPages = async () => (await caches.keys()).filter((name) => name.startsWith(PAGES));

async function forget(exceptStore) {
  const names = (await storesOfPages()).filter((name) => name !== exceptStore);
  await Promise.all(names.map((name) => caches.delete(name)));
}

async function drop(path) {
  for (const name of await storesOfPages()) await (await caches.open(name)).delete(path);
}

async function keep(path, user) {
  // Opened before the question goes out: when somebody logs out before the answer, the copy goes
  // along with the store that was thrown away.
  const store = await caches.open(PAGES + user);
  const res = await fetch(`${path}?offline=1`, { redirect: "manual", cache: "no-store" });
  if (res.type === "opaqueredirect" || res.redirected) return forget();
  if (res.status >= 500) return;
  const html = res.ok ? await res.text() : "";
  // The page writes this itself, for the chef of the shift and nobody else.
  const mark = html.match(/data-offline-copy="([^"]+)" data-label="([^"]*)"/);
  if (!mark || mark[1] !== user) return drop(path);

  await forget(PAGES + user);
  const headers = { "content-type": "text/html; charset=utf-8", "x-kept-at": String(Date.now()), "x-label": mark[2] };
  await store.put(path, new Response(html, { headers }));
}

async function keptPage(path) {
  for (const name of await storesOfPages()) {
    const store = await caches.open(name);
    for (const req of await store.keys()) {
      const copy = await store.match(req);
      if (Date.now() - Number(copy.headers.get("x-kept-at")) > KEEP_FOR) await store.delete(req);
    }
    const copy = await store.match(path);
    if (copy) return copy;
  }
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    payload = { title: "Chef & Serve", body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "Chef & Serve";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: payload.tag || "cs-notify",
      data: { url: payload.url || "/chef" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target =
    (event.notification.data && event.notification.data.url) || "/chef";
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.includes(target) && "focus" in client) return client.focus();
        }
        return self.clients.openWindow(target);
      }),
  );
});
