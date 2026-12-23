/**
 * CSP violation reporter — PR-S1D.
 *
 * Receives reports from browsers when our Content-Security-Policy-Report-Only
 * header would have blocked a resource. Each report is written to error_log
 * at severity 'info' so we can build the allowlist before flipping CSP to
 * enforce mode.
 *
 * Browsers POST with content-type `application/csp-report` (legacy) or
 * `application/reports+json` (Reporting API). We accept both.
 *
 * Anybody can post here, and the office reads what is stored. So only what a real report says is
 * kept: a directive of the standard, and addresses without their query, which can hold a secret.
 * One sender gets a limited number of reports an hour into the log.
 *
 * Response is always 204 — we never tell the browser anything went wrong;
 * silent absorption is the spec.
 */

import { db } from "@/lib/db/client";
import { errorLog } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { checkRateLimit, extractClientIp } from "@/lib/rate-limit";

const MAX_BYTES = 16 * 1024;
const MAX_ADDRESS = 300;

const DIRECTIVES = new Set([
  "default-src", "script-src", "script-src-elem", "script-src-attr", "style-src", "style-src-elem", "style-src-attr",
  "img-src", "font-src", "media-src", "connect-src", "frame-src", "child-src", "worker-src", "manifest-src",
  "object-src", "base-uri", "form-action", "frame-ancestors",
]);
/** What a browser writes instead of an address: code in the page itself, or only the scheme. */
const NO_ADDRESS = new Set([
  "inline", "eval", "wasm-eval", "self", "data", "blob", "about", "filesystem",
  "chrome-extension", "moz-extension", "safari-web-extension",
]);

/** The text of the request, or null when it is too long. Stops reading there. */
async function bodyOf(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const text = new TextDecoder();
  let read = "";
  for (let bytes = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) return read + text.decode();
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    read += text.decode(value, { stream: true });
  }
}

/** Our file storage. A path there holds the name of the file, which can be a copy of an ID. */
const isStorage = (host: string): boolean => Boolean(env.R2_ENDPOINT) && host.endsWith(new URL(env.R2_ENDPOINT!).host);

/** Without login, query and part of the page. Null when it is no address of the web. */
function addressOf(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const { protocol, origin, host, pathname } = new URL(value);
  if (!/^(https?|wss?):$/.test(protocol)) return null;
  return isStorage(host) ? origin : `${origin}${pathname}`.slice(0, MAX_ADDRESS);
}

/** An older browser sends the whole rule: the directive is its first word. */
function directiveOf(value: unknown): string | null {
  const name = typeof value === "string" ? value.trim().split(" ")[0]! : "";
  return DIRECTIVES.has(name) ? name : null;
}

const blockedOf = (value: unknown): string | null =>
  typeof value === "string" && NO_ADDRESS.has(value.replace(/:$/, "")) ? value : addressOf(value);

type Report = Record<string, unknown> | null | undefined;

export async function POST(request: Request): Promise<Response> {
  try {
    const parsed: unknown = JSON.parse((await bodyOf(request)) ?? "null");
    // The Reporting API sends an array of reports.
    const body = Array.isArray(parsed) ? (parsed[0] as { body?: Report } | null)?.body : null;
    const legacy = (parsed as { "csp-report"?: Report } | null)?.["csp-report"];

    const violatedDirective = directiveOf(body?.effectiveDirective ?? legacy?.["violated-directive"]);
    const blockedUri = blockedOf(body?.blockedURL ?? legacy?.["blocked-uri"]);
    if (violatedDirective && blockedUri && (await checkRateLimit("csp_report_ip", extractClientIp(request.headers))).ok) {
      const disposition = body?.disposition ?? legacy?.disposition;
      await db.insert(errorLog).values({
        message: `CSP report: ${violatedDirective} blocked ${blockedUri}`,
        severity: "info",
        url: addressOf(body?.documentURL ?? legacy?.["document-uri"]),
        context: {
          csp: true,
          violatedDirective,
          blockedUri,
          disposition: disposition === "enforce" || disposition === "report" ? disposition : undefined,
        },
      });
    }
  } catch {
    /* Not a report, or no database: silently absorb. */
  }

  return new Response(null, { status: 204 });
}
