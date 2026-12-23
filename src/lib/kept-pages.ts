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
