import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

/** The page a request came from. Next gives one `headers()` promise per request, and that is the key. */
const pages = new WeakMap<object, string>();

/**
 * `goTo` cannot wait for the headers, so `requireAuth` reads them for it. The login pages have no
 * `requireAuth` and do not need this: their answer stands next to the button.
 */
export async function rememberPage(): Promise<void> {
  const request = headers();
  const page = (await request).get("referer");
  if (page) pages.set(request, page);
}

/**
 * How a server action sends somebody on. Use this instead of `redirect()`, which since Next.js 16 only
 * draws the page itself: the menu, the badges and the bell around it would keep their old numbers, and
 * Back would show the page from before the press. Only in a server action: elsewhere this throws.
 */
export function goTo(address: string): never {
  refresh();
  redirect(...stepFrom(pages.get(headers()), address));
}

/** The same for a check that pages use too. While a page is drawn there is nothing to refresh, and Next refuses. */
export function leave(address: string): never {
  try {
    refresh();
  } catch {
    // Not in an action.
  }
  redirect(address);
}

/**
 * Back to the page somebody is on already. The same address twice does not scroll to the top, where the
 * answer is, so every second one gets `again=1`. It takes the place of the last one: one press on Back
 * leaves the page, however often somebody saved.
 */
export function stepFrom(page: string | undefined, address: string): [address: string, how: "push" | "replace"] {
  if (!page || !URL.canParse(page)) return [address, "push"];
  const [from, to] = [new URL(page), new URL(address, page)];
  const sameAddress = to.search === from.search;
  from.searchParams.delete("again");
  if (to.origin !== from.origin || to.pathname !== from.pathname || `${to.searchParams}` !== `${from.searchParams}`) return [address, "push"];
  if (!sameAddress) return [address, "replace"];
  to.searchParams.set("again", "1");
  return [`${to.pathname}${to.search}${to.hash}`, "replace"];
}
