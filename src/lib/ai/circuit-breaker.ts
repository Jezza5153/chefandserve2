/**
 * AI circuit breaker — DB-backed (serverless has no memory between invocations), stored in
 * business_settings['ai_breaker'] like the usage tally (no migration).
 *
 * 3 consecutive provider failures within 10 min → breaker opens for 5 min: chat routes answer
 * with "het is nu druk" WITHOUT calling the model (no error-hammering, no burned retries), and
 * the office gets a throttled notification. Any success resets the count.
 * Every helper fails OPEN (a breaker hiccup must never block the assistant itself).
 */
import { eq } from "drizzle-orm";

import { alertOffice } from "@/lib/ai/office-alert";
import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";

const KEY = "ai_breaker";
const TRIP_AFTER = 3; // consecutive failures…
const WINDOW_MS = 10 * 60_000; // …within this window…
const COOLDOWN_MS = 5 * 60_000; // …open the breaker this long.

type BreakerBag = { fails: number; lastFailAt: number | null; openUntil: number | null };

function readBag(value: unknown): BreakerBag {
  const v = (value ?? {}) as Partial<BreakerBag>;
  return {
    fails: typeof v.fails === "number" ? v.fails : 0,
    lastFailAt: typeof v.lastFailAt === "number" ? v.lastFailAt : null,
    openUntil: typeof v.openUntil === "number" ? v.openUntil : null,
  };
}

async function load(): Promise<BreakerBag> {
  const [row] = await db
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, KEY))
    .limit(1);
  return readBag(row?.value);
}

async function save(bag: BreakerBag): Promise<void> {
  await db
    .insert(businessSettings)
    .values({ key: KEY, value: bag })
    .onConflictDoUpdate({ target: businessSettings.key, set: { value: bag, updatedAt: new Date() } });
}

/** True → skip the LLM call and answer with the storing-message. Fails open. */
export async function breakerOpen(now = Date.now()): Promise<boolean> {
  try {
    const bag = await load();
    return bag.openUntil != null && bag.openUntil > now;
  } catch {
    return false;
  }
}

/** Reset after a healthy run — only writes when there was something to reset. */
export async function recordAiSuccess(): Promise<void> {
  try {
    const bag = await load();
    if (bag.fails === 0 && bag.openUntil == null) return;
    await save({ fails: 0, lastFailAt: null, openUntil: null });
  } catch {
    // best-effort
  }
}

/** Count a provider failure; trip + notify (throttled) when the threshold is hit. */
export async function recordAiFailure(now = Date.now()): Promise<void> {
  try {
    const bag = await load();
    const inWindow = bag.lastFailAt != null && now - bag.lastFailAt < WINDOW_MS;
    const fails = (inWindow ? bag.fails : 0) + 1;
    const tripped = fails >= TRIP_AFTER;
    await save({
      fails,
      lastFailAt: now,
      openUntil: tripped ? now + COOLDOWN_MS : bag.openUntil,
    });
    if (tripped) await notifyBreakerTripped();
  } catch {
    // best-effort
  }
}

const notifyBreakerTripped = () =>
  alertOffice({
    type: "ai_breaker_alert",
    title: "AI-assistent tijdelijk gepauzeerd",
    body: "Het taalmodel gaf meerdere fouten achter elkaar. De assistent wacht een paar minuten en gaat daarna vanzelf verder. Houdt dit aan? Kijk op /admin/system.",
    actionUrl: "/admin/system",
  });
