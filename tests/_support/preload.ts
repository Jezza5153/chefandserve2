/**
 * Loaded before every test (see `npm test`).
 *
 * 1. Fills in invented settings, so `src/lib/env.ts` passes without a `.env` file.
 *    They overwrite what the shell holds: a test can never reach a real database.
 * 2. Replaces `fetch`. Database calls go to the in-process Postgres of `./db`, mail lands in
 *    `mails`, every other address throws.
 * 3. Gives stand-ins for what only exists inside a running server: login, cookies, cache.
 */
import Module from "node:module";
import { join } from "node:path";

const FAKE_DB = "postgresql://test:test@db.test.invalid/test";
const settings: Record<string, string> = {
  AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
  AUTH_URL: "https://app.test.invalid",
  DATABASE_URL: FAKE_DB,
  DATABASE_URL_UNPOOLED: FAKE_DB,
  RESEND_API_KEY: "re_test_dummy",
  RESEND_FROM_EMAIL: "from@test.invalid",
  JEZZA_EMAIL: "admin@test.invalid",
  MAARTEN_EMAIL: "owner@test.invalid",
  GINA_EMAIL: "owner2@test.invalid",
  NEXT_PUBLIC_SITE_URL: "https://www.test.invalid",
  NEXT_PUBLIC_APP_URL: "https://app.test.invalid",
  TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  RATE_LIMIT_HASH_SECRET: "test-rate-limit-0123456789abcdef0123456789",
  PII_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  AI_CONFIRM_SECRET: "test-confirm-0123456789abcdef0123456789abcdef",
};
/** Settings that would switch on an outside service or a feature. */
const cleared = /^(OPENAI_|ANTHROPIC_|AI_|R2_|TURNSTILE_|VAPID_|SENTDM_|SENT_|APP_ENV|MAIL_REDIRECT_TO|CRON_SECRET|VERCEL|JOTFORM_|DOCUMENT_REVIEW_REQUIRED)|_ENABLED$/;
for (const name of Object.keys(process.env)) if (cleared.test(name)) delete process.env[name];
Object.assign(process.env, settings);
// The servers run in UTC. A test that passes only in Dutch time hides a bug.
process.env.TZ = "UTC";

type Handler = (url: string, init?: RequestInit) => Promise<Response> | undefined;
const handlers: Handler[] = [];
/** Answer an outside call in a test. Return `undefined` to pass it on. */
export function onFetch(handler: Handler): () => void {
  handlers.unshift(handler);
  return () => void handlers.splice(handlers.indexOf(handler), 1);
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  for (const handler of [...handlers]) {
    const answer = handler(url, init);
    if (answer) return answer;
  }
  throw new Error(`Test tried to reach ${new URL(url).host}`);
}) as typeof fetch;

/** Mail the app sent, newest last. Emptied before every test by `useDatabase`. */
export const mails: { to: string[]; cc?: string[]; subject: string; html: string; reply_to?: string; attachments?: { filename: string; content: string }[] }[] = [];
/** Set to make the mail service refuse, with this message. */
export const mailService: { refuse?: string } = {};
onFetch((url, init) => {
  if (!url.startsWith("https://api.resend.com/emails")) return undefined;
  if (mailService.refuse) {
    return Promise.resolve(Response.json({ name: "daily_quota_exceeded", message: mailService.refuse }, { status: 429 }));
  }
  mails.push(JSON.parse(String(init?.body)));
  return Promise.resolve(Response.json({ id: `mail-${mails.length}` }));
});

/** Paths passed to `revalidatePath`. Emptied before every test by `useDatabase`. */
export const revalidated: string[] = [];

/** Who is logged in. `signIn` in `./factories` fills it; `null` is nobody. */
export const login: { session: unknown } = { session: null };
/** Cookies of the pretend request. */
export const cookieJar = new Map<string, string>();
const cookies = {
  get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
  getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
  has: (name: string) => cookieJar.has(name),
  set: (a: string | { name: string; value: string }, value?: string) =>
    void (typeof a === "string" ? cookieJar.set(a, value ?? "") : cookieJar.set(a.name, a.value)),
  delete: (a: string | { name: string }) => void cookieJar.delete(typeof a === "string" ? a : a.name),
};
/** Filled by `./db`. */
export const transaction: { run: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> } = {
  run: () => Promise.reject(new Error("Call useDatabase() first")),
};

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown;
const stubs = new Map<string, unknown>();
/** `"@/lib/x"` → the file's full path without extension, so every way to load it is caught. */
function key(request: string): string {
  const path = request.startsWith("@/") ? join(process.cwd(), "src", request.slice(2)) : request;
  return path.replace(/^file:\/\//, "").replace(/\?.*$/, "").replace(/(\/index)?\.tsx?$/, "");
}
/**
 * Replace a module, named the way the code imports it: `"@/lib/auth"` or a package name.
 * Imports run first, so call this from a file that is imported before the module under test.
 */
export function stubModule(request: string, value: unknown): void {
  stubs.set(key(request), value);
}
const internals = Module as unknown as { _load: Loader; _resolveFilename: (...args: unknown[]) => string };
const load = internals._load;
internals._load = function (this: unknown, request, parent, isMain) {
  if (stubs.has(request)) return stubs.get(request);
  if (/^(@\/|\.|\/|file:)/.test(request)) {
    const file = key(internals._resolveFilename(request, parent, isMain));
    if (stubs.has(file)) return stubs.get(file);
  }
  return load.call(this, request, parent, isMain);
};

stubModule("server-only", {});
stubModule("next/cache", {
  refresh: () => undefined,
  revalidatePath: (path: string) => void revalidated.push(path),
  revalidateTag: () => undefined,
  unstable_cache: (fn: unknown) => fn,
  unstable_noStore: () => undefined,
});
stubModule("next/headers", {
  cookies: () => Promise.resolve(cookies),
  headers: () => Promise.resolve(new Headers({ "x-forwarded-for": "192.0.2.1", "user-agent": "test" })),
});
stubModule("@/lib/auth", { auth: () => Promise.resolve(login.session) });
stubModule("@/lib/db/tx", { withTx: (fn: (tx: unknown) => Promise<unknown>) => transaction.run(fn) });
