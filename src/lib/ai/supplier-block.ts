/**
 * Remembers that the supplier refuses every call: the credit is used up, the key is not accepted, or
 * our own monthly limit there is reached. Nobody tries again until a person has done something. A new
 * key or another supplier counts as done; otherwise the owner presses "Probeer opnieuw" on
 * /admin/assistant. Only the monthly limit also passes by waiting: the block ends with the month.
 * One row in business_settings.
 */
import { eq, sql } from "drizzle-orm";

import { aiKey, aiProvider } from "@/lib/ai/config";
import { alertOffice } from "@/lib/ai/office-alert";
import { hashInput } from "@/lib/ai/runtime/confirm-token";
import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";

const KEY = "ai_supplier_block";

export type SupplierBlock = {
  reason: "no_credit" | "bad_key" | "over_budget";
  since: string;
  /** When it passes by itself. */
  until?: string;
};

/** Recognises the key without storing any of it. */
const account = () => hashInput([aiProvider(), aiKey()]);

/** The months of the supplier start at midnight in UTC, not at midnight here. */
const nextMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();

const ALERTS: Record<SupplierBlock["reason"], { title: string; body: string }> = {
  no_credit: {
    title: "De assistent is gestopt",
    body: "Het tegoed voor het taalmodel is op. Vul het aan en zet de assistent daarna weer aan.",
  },
  bad_key: {
    title: "De assistent is gestopt",
    body: "De sleutel van het taalmodel werkt niet meer. Zet er een nieuwe in, dan start de assistent weer.",
  },
  over_budget: {
    title: "Het maandbudget van de assistent is op",
    body: "Verhoog de limiet bij de leverancier van het taalmodel en zet de assistent daarna weer aan. Anders werkt hij pas weer in de nieuwe maand.",
  },
};

export async function supplierBlock(now = new Date()): Promise<SupplierBlock | null> {
  const [row] = await db
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, KEY))
    .limit(1);
  const value = row?.value as (SupplierBlock & { account: string }) | undefined;
  if (value?.account !== account()) return null;
  return value.until && new Date(value.until) <= now ? null : value;
}

export async function rememberSupplierBlock(reason: SupplierBlock["reason"], now = new Date()): Promise<void> {
  const value = {
    reason,
    since: now.toISOString(),
    account: account(),
    ...(reason === "over_budget" && { until: nextMonth(now) }),
  };
  const isNew = await db
    .insert(businessSettings)
    .values({ key: KEY, value })
    .onConflictDoUpdate({
      target: businessSettings.key,
      set: { value, updatedAt: now },
      setWhere: sql`${businessSettings.value} ->> 'account' <> ${value.account}
        OR (${businessSettings.value} ->> 'until')::timestamptz <= ${now.toISOString()}`,
    })
    .returning({ key: businessSettings.key });
  if (isNew.length === 0) return;

  // A type per reason: a message about the credit this morning may not hold back this one.
  await alertOffice({ type: `ai_${reason}`, ...ALERTS[reason], actionUrl: "/admin/assistant" });
}

export async function clearSupplierBlock(): Promise<void> {
  await db.delete(businessSettings).where(eq(businessSettings.key, KEY));
}
