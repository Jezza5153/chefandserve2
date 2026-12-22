/**
 * The address as the site serves it: without a slash at the end. `navigation` in `site.ts`
 * and some pages still write one, and that costs a visitor and a search engine an extra step.
 */
export function withoutSlash(address: string): string {
  return address.length > 1 ? address.replace(/\/$/, "") : address;
}
