/**
 * Business settings — PR-SET-1.
 *
 * Company-wide operational config the OWNER controls without a developer or env
 * change. KV over the `business_settings` table; `value` jsonb holds a boolean
 * flag ({"enabled":true}) today and richer settings (SLAs, rates) later. 60s
 * in-memory cache (mirrors routeFor() in notifications.ts) so hot reads are cheap.
 *
 * NOTE: Railway workers CANNOT import this (it pulls in the Next.js db client);
 * they read the same row via raw SQL — see workers/hours-reminders.ts.
 */

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { MONEY_ASSUMPTIONS, type MoneyAssumptions } from "@/lib/money";
import { saveSettingsForm, type FormSaved, type FormValues } from "@/lib/settings-form";

type CacheEntry = { value: Record<string, unknown>; cachedAt: number };
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map<string, CacheEntry>();

/** Known setting keys — extend as new toggles are added. */
export const SETTING_KEYS = {
  hoursReminders: "hours_reminders",
  dailyBriefing: "daily_briefing",
  moneyAssumptions: "money_assumptions",
  /* FLYWHEEL: the availability-reminder worker gated on this key since it shipped, but
   * the key was never declared here and no UI wrote it — so the worker was unreachable
   * except by a manual DB insert. The one dataset everything drinks from
   * (chef_availability) had a reminder loop that could never be switched on. */
  availabilityReminders: "availability_reminders",
} as const;

/** Raw jsonb value for a key (cached). Returns {} when no row exists. */
export async function getSetting(key: string): Promise<Record<string, unknown>> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.cachedAt < CACHE_TTL_MS) return hit.value;

  const [row] = await db
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, key))
    .limit(1);

  const value = (row?.value as Record<string, unknown>) ?? {};
  cache.set(key, { value, cachedAt: now });
  return value;
}

/** Boolean feature flag. Default FALSE (safe) when the row/flag is unset. */
export async function getFlag(key: string): Promise<boolean> {
  const v = await getSetting(key);
  return v.enabled === true;
}

/** Upsert a boolean flag + invalidate the cache. Caller records the audit row. */
export async function setFlag(
  key: string,
  enabled: boolean,
  userId: string,
): Promise<void> {
  await db
    .insert(businessSettings)
    .values({ key, value: { enabled }, updatedBy: userId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: businessSettings.key,
      set: { value: { enabled }, updatedBy: userId, updatedAt: new Date() },
    });
  cache.delete(key);
}

/**
 * One statement, and only these parts of the setting: whatever else is in it stays, also what is saved
 * at the same moment. So pass only what changed. For a form that people fill in: `saveSettingsForm`.
 */
export async function setSettingValue(
  key: string,
  value: Record<string, unknown>,
  userId: string,
): Promise<void> {
  await db
    .insert(businessSettings)
    .values({ key, value, updatedBy: userId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: businessSettings.key,
      set: { value: sql`${businessSettings.value} || excluded.value`, updatedBy: userId, updatedAt: new Date() },
    });
  cache.delete(key);
}

/** Invalidate the cache for a key (or all). */
export function invalidateSettingCache(key?: string): void {
  if (key) cache.delete(key);
  else cache.clear();
}

/* ---------- Daily briefing ("dagstart") config -------------------------- */

export type DailyBriefingConfig = {
  /** Master switch. Default OFF — the owner opts in (so nothing goes out before launch). */
  enabled: boolean;
  /** Hour of day to send, 0–23, Europe/Amsterdam. The Railway ticker fires at this hour. */
  hour: number;
  /** Delivery channels. WhatsApp stays off until a Meta-approved template lands. */
  channels: { app: boolean; email: boolean; whatsapp: boolean };
  /** The accounts that get it. Empty: the first owner. `morningReaders` finds them. */
  to: string[];
  /** Optional WhatsApp recipient (E.164) — used once the template is approved. */
  whatsappTo?: string;
  /** Amsterdam day-key of the last send. Only the job writes it: that is what keeps it at one a day. */
  lastSentDate?: string;
};

/** The stored value with the defaults applied. */
export function readDailyBriefing(v: Record<string, unknown>): DailyBriefingConfig {
  const ch = (v.channels as Record<string, unknown> | undefined) ?? {};
  return {
    enabled: v.enabled === true,
    hour: typeof v.hour === "number" && v.hour >= 0 && v.hour <= 23 ? v.hour : 7,
    channels: { app: ch.app !== false, email: ch.email !== false, whatsapp: ch.whatsapp === true },
    to: Array.isArray(v.to) ? v.to.filter((id): id is string => typeof id === "string") : [],
    whatsappTo: typeof v.whatsappTo === "string" ? v.whatsappTo : undefined,
    lastSentDate: typeof v.lastSentDate === "string" ? v.lastSentDate : undefined,
  };
}

/** Normalised daily-briefing config. Read by the cron + the settings UI. */
export async function getDailyBriefingConfig(): Promise<DailyBriefingConfig> {
  return readDailyBriefing(await getSetting(SETTING_KEYS.dailyBriefing));
}

/** What the settings page holds of it: "aan" or "uit" for every box, the hour, and the ids of who gets it. */
export type DailyBriefingForm = Record<"enabled" | "app" | "email" | "whatsapp", "aan" | "uit"> & { hour: number; to: string };
/** One text for the same people, in whatever order they come. */
export const readersField = (ids: string[]) => [...new Set(ids)].sort().join(",");

const onOff = (on: boolean) => (on ? "aan" : "uit");
export const dailyBriefingForm = ({ enabled, hour, channels, to }: DailyBriefingConfig): DailyBriefingForm => ({
  enabled: onOff(enabled),
  hour,
  to: readersField(to),
  app: onOff(channels.app),
  email: onOff(channels.email),
  whatsapp: onOff(channels.whatsapp),
});

/** Saves only what differs from `opened`, the form as the page showed it. */
export async function setDailyBriefing(form: DailyBriefingForm, userId: string, opened: DailyBriefingForm): Promise<FormSaved> {
  const res = await saveSettingsForm({
    key: SETTING_KEYS.dailyBriefing,
    action: "business_settings.updated",
    userId,
    typed: form,
    opened,
    read: (stored) => dailyBriefingForm(readDailyBriefing(stored)),
    write: (stored, { enabled, hour, to, ...boxes }) => ({
      ...stored,
      ...(enabled === undefined ? {} : { enabled: enabled === "aan" }),
      ...(hour === undefined ? {} : { hour }),
      ...(to === undefined ? {} : { to: String(to).split(",").filter(Boolean) }),
      channels: {
        ...(stored.channels as object | undefined),
        ...Object.fromEntries(Object.entries(boxes).map(([channel, box]) => [channel, box === "aan"])),
      },
    }),
  });
  invalidateSettingCache(SETTING_KEYS.dailyBriefing);
  return res;
}

/* ---------- Money assumptions (CHEF-PR8 — owner-editable tax/wage table) ---- */

/** Numeric fields the owner can tune; the rest fall back to the code defaults. */
const MONEY_NUMERIC_KEYS = [
  "vacationPct",
  "payrollEffectiveTaxPct",
  "noKortingExtraPct",
  "zzpIncomeTaxReservePct",
  "zzpZvwPct",
  "vatPct",
  "employerChargesPct",
] as const;

/** What the money page holds. An empty `source` brings ours back. */
export type MoneyForm = Record<(typeof MONEY_NUMERIC_KEYS)[number], number> & { source: string };

/** What the owner saved, over the defaults in the code. */
function withDefaults(v: Record<string, unknown>): MoneyAssumptions {
  const out: MoneyAssumptions = { ...MONEY_ASSUMPTIONS };
  for (const k of MONEY_NUMERIC_KEYS) {
    const n = v[k];
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) out[k] = n;
  }
  if (typeof v.lastUpdated === "string" && v.lastUpdated) out.lastUpdated = v.lastUpdated;
  if (typeof v.source === "string" && v.source) out.source = v.source;
  return out;
}

/**
 * The live money assumptions = the owner's business_settings override merged over
 * the MONEY_ASSUMPTIONS code defaults. Server-only (DB). The Money Explainer +
 * vakantiegeld estimate read THIS so the owner can verify/tune against the current
 * loontabellen in-app — the prerequisite for flipping MONEY_EXPLAINER_ENABLED.
 */
export async function getMoneyAssumptions(): Promise<MoneyAssumptions> {
  return withDefaults(await getSetting(SETTING_KEYS.moneyAssumptions));
}

/**
 * Saves only what differs from `opened`, the values as the page showed them. Every save says that
 * somebody looked at these numbers today.
 */
export async function setMoneyAssumptions(value: MoneyForm, userId: string, opened: MoneyForm): Promise<FormSaved> {
  const res = await saveSettingsForm({
    key: SETTING_KEYS.moneyAssumptions,
    action: "business_settings.money_assumptions_updated",
    userId,
    typed: { ...value, source: value.source || MONEY_ASSUMPTIONS.source },
    opened,
    always: { lastUpdated: amsterdamDayKey(new Date()) },
    read: (stored): FormValues => ({ ...withDefaults(stored) }),
    write: (stored, changes) => {
      const next = { ...stored, ...changes };
      if (next.source === MONEY_ASSUMPTIONS.source) delete next.source;
      return next;
    },
  });
  invalidateSettingCache(SETTING_KEYS.moneyAssumptions);
  return res;
}
