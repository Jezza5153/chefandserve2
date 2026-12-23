/**
 * Rate limiter — fixed-window counter with HMAC-hashed keys.
 *
 * PR-S1A. AVG hardening: we never store raw email or IP. Each `(scope,
 * identifier)` pair is HMAC-sha256'd into a single column primary key.
 *
 * Critical design rule (do not change without re-reading the plan):
 *   The IP-only scope key derivation MUST NOT include the email — otherwise
 *   an attacker rotates emails to bypass the IP-per-hour ceiling.
 *
 *   magic_link_email  → hash(scope + ":" + lower(trim(email)))      3 / 10 min
 *   magic_link_ip     → hash(scope + ":" + normalizedIp)            10 / hour
 *   totp_verify       → hash(scope + ":" + userId)                  5 / 5 min
 *
 * Two gates per login mail:
 *   hitOrThrow("magic_link_email", email,  3, 600)
 *   hitOrThrow("magic_link_ip",    ip,    10, 3600)
 *
 * Logging in with a password uses `takeAttempt` instead: a few tries are free,
 * then every next one has to wait longer.
 *
 * Atomic UPSERT keeps the operation race-free under concurrent requests.
 *
 * Web Crypto only: `auth.ts` pulls this file into the middleware bundle, where
 * `node:crypto` does not exist.
 */

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { rateLimits } from "@/lib/db/schema";
import { env } from "@/lib/env";

export type RateLimitScope =
  | "magic_link_email"
  | "magic_link_ip"
  | "login_mail"
  | "totp_verify"
  | "chef_apply_ip"
  | "client_request_ip"
  | "intake_webhook_ip"
  | "csp_report_ip"
  | "ai_chat_user"
  | "ai_feedback_user"
  | "ai_conversation_user"
  | "ai_reader_user";

export type RateLimitResult =
  | { ok: true; remaining: number }
  | { ok: false; retryAfterSec: number };

/* ---------- key derivation ------------------------------------------------ */

function requireSecret(): string {
  const s = env.RATE_LIMIT_HASH_SECRET;
  if (!s) {
    throw new Error(
      "RATE_LIMIT_HASH_SECRET is not set. Generate one via " +
        "`openssl rand -base64 32` and add to Vercel env (production + " +
        "preview + development).",
    );
  }
  return s;
}

/** Stable derivation. Lowercase + trim email; trust caller for IP/userId shape. */
export async function hashKey(
  scope: RateLimitScope | AttemptScope,
  identifier: string,
): Promise<string> {
  const norm =
    scope === "magic_link_email" ? identifier.trim().toLowerCase() : identifier;
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    text.encode(requireSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, text.encode(`${scope}:${norm}`));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

/* ---------- IP normalization --------------------------------------------- */

/** Extract first non-empty IP from `x-forwarded-for`, fall back to a sentinel. */
export function extractClientIp(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = headers.get("x-real-ip");
  if (real) return real.trim();
  return "unknown";
}

/* ---------- hit logic ---------------------------------------------------- */

/**
 * Atomic increment-or-create within the window.
 *
 * Returns `{ ok: true }` on hit allowed, `{ ok: false, retryAfterSec }` when
 * the threshold has been exceeded. Audit-log writes are the caller's job.
 */
export async function hitOrThrow(
  scope: RateLimitScope,
  identifier: string,
  max: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const keyHash = await hashKey(scope, identifier);
  const windowMs = windowSeconds * 1000;
  const now = Date.now();

  // Single round-trip atomic UPSERT.
  //
  //  - If row doesn't exist: insert with count=1, window_start=now.
  //  - If row exists AND window is expired (now - window_start > windowSec):
  //      reset count to 1, advance window_start to now.
  //  - If row exists AND within window: count = count + 1.
  //
  // Then we read back count to decide allow/reject.
  const result = await db.execute(sql`
    INSERT INTO rate_limits (key_hash, scope, count, window_start, updated_at)
    VALUES (${keyHash}, ${scope}, 1, to_timestamp(${now / 1000}), to_timestamp(${now / 1000}))
    ON CONFLICT (key_hash) DO UPDATE
       SET count        = CASE
             WHEN rate_limits.window_start + (${windowSeconds} || ' seconds')::interval < now()
               THEN 1
             ELSE rate_limits.count + 1
           END,
           window_start = CASE
             WHEN rate_limits.window_start + (${windowSeconds} || ' seconds')::interval < now()
               THEN now()
             ELSE rate_limits.window_start
           END,
           updated_at   = now()
    RETURNING count, EXTRACT(EPOCH FROM window_start)::int AS window_start_epoch
  `);

  // Drizzle Neon HTTP driver returns `result` shape — check both common shapes
  const row = Array.isArray(result)
    ? (result[0] as { count?: number; window_start_epoch?: number } | undefined)
    : (
        (result as unknown as { rows?: Array<{ count?: number; window_start_epoch?: number }> })
          .rows?.[0]
      );

  const count = Number(row?.count ?? 0);
  const windowStartEpoch = Number(row?.window_start_epoch ?? now / 1000);

  if (count <= max) {
    return { ok: true, remaining: max - count };
  }

  const elapsedMs = now - windowStartEpoch * 1000;
  const retryAfterSec = Math.max(1, Math.ceil((windowMs - elapsedMs) / 1000));
  return { ok: false, retryAfterSec };
}

/* ---------- standard thresholds ------------------------------------------ */

export const THRESHOLDS = {
  magic_link_email: { max: 3, windowSeconds: 10 * 60 },
  magic_link_ip: { max: 10, windowSeconds: 60 * 60 },
  // Every login link, also when asked for without the login page. A little above
  // `magic_link_email`, so the page is the first to say "too many".
  login_mail: { max: 5, windowSeconds: 10 * 60 },
  totp_verify: { max: 5, windowSeconds: 5 * 60 },
  // Public chef-application form: 5 submissions per IP per hour.
  chef_apply_ip: { max: 5, windowSeconds: 60 * 60 },
  // Public klant staff-request form: 5 submissions per IP per hour.
  client_request_ip: { max: 5, windowSeconds: 60 * 60 },
  // Public Jotform intake webhooks (legacy, being retired): cap injection abuse.
  intake_webhook_ip: { max: 60, windowSeconds: 60 * 60 },
  // Reports of a browser about our own pages: one page can send a handful at once.
  csp_report_ip: { max: 60, windowSeconds: 60 * 60 },
  // Owner AI assistant — per-user chat-request ceiling. A human types a handful per minute;
  // this stops a runaway client or over-eager loop from racking up OpenAI cost.
  ai_chat_user: { max: 30, windowSeconds: 60 },
  // 👍/👎 on assistant answers — cheap insert, but cap runaway clients all the same.
  ai_feedback_user: { max: 30, windowSeconds: 60 },
  // Conversation sync (debounced PUT per turn + GET on mount) — same runaway-client cap.
  ai_conversation_user: { max: 30, windowSeconds: 60 },
  // Turning a pasted message or a mail into fields. Every time costs a call to the language model.
  ai_reader_user: { max: 30, windowSeconds: 60 * 60 },
} as const satisfies Record<RateLimitScope, { max: number; windowSeconds: number }>;

/** Convenience wrapper using the standard thresholds. */
export async function checkRateLimit(
  scope: RateLimitScope,
  identifier: string,
): Promise<RateLimitResult> {
  const { max, windowSeconds } = THRESHOLDS[scope];
  return hitOrThrow(scope, identifier, max, windowSeconds);
}

/* ---------- attempts with a growing wait ---------------------------------- */

/**
 * `free` tries without waiting. After that the wait starts at `firstWaitSec` and
 * doubles with every try, up to `maxWaitSec`. All is forgotten after `forgetSec`
 * without a try (longer than the longest wait).
 */
const ATTEMPTS = {
  login_account: { free: 5, firstWaitSec: 30, maxWaitSec: 15 * 60, forgetSec: 60 * 60 },
  // Wider: a whole office can share one address.
  login_address: { free: 30, firstWaitSec: 60, maxWaitSec: 60 * 60, forgetSec: 2 * 60 * 60 },
} as const;

export type AttemptScope = keyof typeof ATTEMPTS;

/**
 * Take one try before the check it is for, so that requests sent at the same
 * moment are counted too. A refused try does not make the wait longer.
 */
export async function takeAttempt(
  scope: AttemptScope,
  identifier: string,
): Promise<RateLimitResult> {
  const { free, firstWaitSec, maxWaitSec, forgetSec } = ATTEMPTS[scope];
  const keyHash = await hashKey(scope, identifier);
  const seconds = (n: number) => sql.raw(`interval '${n} seconds'`);
  const { count, updatedAt, windowStart } = rateLimits;
  const stillFree = sql`${count} < ${sql.raw(String(free))}`;
  const waitEnds = sql`${updatedAt} + interval '1 second' * least(${sql.raw(String(maxWaitSec))}, ${sql.raw(String(firstWaitSec))} * power(2, least(${count} - ${sql.raw(String(free))}, 20)))`;
  const forgotten = sql`${updatedAt} + ${seconds(forgetSec)} < now()`;

  const [taken] = await db
    .insert(rateLimits)
    .values({ keyHash, scope, count: 1, windowStart: sql`now()`, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: rateLimits.keyHash,
      set: {
        count: sql`case when ${forgotten} then 1 else ${count} + 1 end`,
        windowStart: sql`case when ${forgotten} then now() else ${windowStart} end`,
        updatedAt: sql`now()`,
      },
      // Free tries go by the count alone. `now()` is when a request started, so of two at
      // the same moment one can look older than the try that was stored just before it.
      setWhere: sql`${stillFree} or ${waitEnds} <= now()`,
    })
    .returning({ count: rateLimits.count });
  if (taken) return { ok: true, remaining: Math.max(0, free - taken.count) };

  const [row] = await db
    .select({ sec: sql<number>`ceil(extract(epoch from (${waitEnds} - now())))`.mapWith(Number) })
    .from(rateLimits)
    .where(eq(rateLimits.keyHash, keyHash));
  return { ok: false, retryAfterSec: Math.max(1, row?.sec ?? firstWaitSec) };
}

/** The try was right: start again at zero. */
export async function clearAttempts(scope: AttemptScope, identifier: string): Promise<void> {
  await db.delete(rateLimits).where(eq(rateLimits.keyHash, await hashKey(scope, identifier)));
}

/** The try was right, but the key is shared: give back only this one. */
export async function returnAttempt(scope: AttemptScope, identifier: string): Promise<void> {
  await db
    .update(rateLimits)
    .set({ count: sql`greatest(${rateLimits.count} - 1, 0)` })
    .where(eq(rateLimits.keyHash, await hashKey(scope, identifier)));
}
