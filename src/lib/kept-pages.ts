/** The shift pages that public/sw.js keeps on a phone for a kitchen without a signal. */

/** The start of the name of every store with pages, the ones of the first version included. */
const STORE = "cs-chef-";

/** Takes the kept pages off this device, apart from those of `exceptUserId`. Safe without a connection. */
export async function forgetKeptPages(exceptUserId?: string): Promise<void> {
  if (typeof caches === "undefined") return;
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(STORE) && name !== `${STORE}${exceptUserId}`)
      .map((name) => caches.delete(name)),
  );
}

/** Takes the copy of one page off this device: that shift is not there for this chef any more. */
export async function forgetKeptPage(path: string): Promise<void> {
  if (typeof caches === "undefined") return;
  const stores = (await caches.keys()).filter((name) => name.startsWith(STORE));
  await Promise.all(stores.map(async (name) => (await caches.open(name)).delete(path)));
}

/** Takes the copies of all other pages off this device: this chef is not on those shifts (any more). */
export async function keepOnlyPages(paths: string[]): Promise<void> {
  if (typeof caches === "undefined") return;
  for (const name of (await caches.keys()).filter((n) => n.startsWith(STORE))) {
    const store = await caches.open(name);
    for (const page of await store.keys()) {
      if (!paths.includes(new URL(page.url).pathname)) await store.delete(page);
    }
  }
}
