/**
 * Where to go after logging in, read from a "next" value in the address or a form.
 * Only a path on this site; anything else gives `fallback`.
 *
 * Browsers read "\" as "/" and drop tabs and line breaks, so the URL parser decides,
 * not the first characters. No server imports: also used in the browser.
 */
export function safeNextPath(next: unknown, fallback: string): string {
  if (typeof next !== "string" || !next.startsWith("/")) return fallback;
  try {
    const url = new URL(next, "https://this-site.invalid");
    const path = url.pathname + url.search + url.hash;
    // "/.//x" is tidied up to "//x", which is another site again.
    return url.host === "this-site.invalid" && !path.startsWith("//") ? path : fallback;
  } catch {
    return fallback;
  }
}
