/**
 * Where a visitor of the public pages came from: our page, the site before it, our own advert.
 *
 * Only in the memory of the open page: no cookie and no storage, so it is gone when the tab closes
 * or reloads. It leaves the browser together with a form that the visitor sends. What a visitor
 * typed in a search engine, click ids and codes in an address are never read or kept.
 */
import type { Origin } from "@/lib/db/schema";
import { FOUND_US } from "@/lib/domain/origin-label";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

const ADVERT = ["utm_source", "utm_medium", "utm_campaign"] as const;
const ADVERT_NAME = /^[a-z0-9_-]{1,40}$/;
/** A name such as google.nl. Not an address in numbers: that can be somebody's own device. */
const HOST = /^(?=.{4,100}$)([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/;

const withoutWww = (host: string) => host.replace(/^www\./, "");
const OUR_HOST = withoutWww(parse(site.url)?.hostname ?? "");
const isOurs = (host: string) => host === OUR_HOST || host.endsWith(`.${OUR_HOST}`);

/** A phone number, a customer number or a click id has many digits; a name holds a date at most. */
const looksLikeCode = (text: string) => /\d{7}/.test(text) || text.replace(/\D/g, "").length > 8;

/**
 * Keeps what we know and drops the rest, whatever is sent in. Never throws: a request does not
 * fail over this. Null: we do not know where somebody came from.
 */
export function cleanOrigin(raw: unknown): Origin | null {
  if (!raw || typeof raw !== "object") return null;
  const text = (key: keyof Origin) => {
    const value = (raw as Record<string, unknown>)[key];
    return typeof value === "string" && value.length <= 200 ? value.trim() : "";
  };
  const origin: Origin = {};

  const path = text("landing");
  const landing = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (Object.keys(publicPages).includes(landing)) origin.landing = landing;

  const referrer = withoutWww(text("referrer").toLowerCase());
  if (HOST.test(referrer) && !isOurs(referrer) && !looksLikeCode(referrer)) origin.referrer = referrer;

  for (const key of ADVERT) {
    const name = text(key).toLowerCase();
    if (ADVERT_NAME.test(name) && !looksLikeCode(name)) origin[key] = name;
  }

  const how = text("how");
  if (Object.keys(FOUND_US).includes(how)) origin.how = how;

  return Object.keys(origin).length > 0 ? origin : null;
}

function parse(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

/** What the address of the first page and `document.referrer` say, cleaned before anything is kept. */
export function readOrigin(address: string, cameFrom: string): Origin | null {
  const here = parse(address);
  const before = parse(cameFrom);
  if (!here) return null;
  // After a full load inside the site the visit began on the page before this one.
  const inside = before?.host === here.host;
  const first = inside ? before! : here;
  return cleanOrigin({
    landing: first.pathname,
    referrer: inside ? undefined : before?.hostname,
    ...Object.fromEntries(ADVERT.map((key) => [key, first.searchParams.get(key)])),
  });
}

/** Of this visit; undefined until the first page is open. Never set on the server, where visitors share it. */
let visit: Origin | null | undefined;

/** Call in the browser, on every page: only the first one counts. */
export function rememberVisit(): void {
  if (visit === undefined) visit = readOrigin(window.location.href, document.referrer);
}

/** To send along with a form. */
export function visitOrigin(): Origin | null {
  return visit ?? null;
}
