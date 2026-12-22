/**
 * Remembers that the supplier refuses every call: the credit is used up, or the key is not
 * accepted. Waiting does not help, so nobody tries again until a person has done something. A new
 * key or another supplier counts as done; otherwise the owner presses "Probeer opnieuw" on
 * /admin/assistant. One row in business_settings.
 */
import { eq, sql } from "drizzle-orm";

import { aiKey, aiProvider } from "@/lib/ai/config";
import { alertOffice } from "@/lib/ai/office-alert";
import { hashInput } from "@/lib/ai/runtime/confirm-token";
import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";

const KEY = "ai_supplier_block";

export type SupplierBlock = { reason: "no_credit" | "bad_key"; since: string };

/** Recognises the key without storing any of it. */
const account = () => hashInput([aiProvider(), aiKey()]);

export async function supplierBlock(): Promise<SupplierBlock | null> {
  const [row] = await db
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, KEY))
    .limit(1);
  const value = row?.value as (SupplierBlock & { account: string }) | undefined;
  return value?.account === account() ? value : null;
}

export async function rememberSupplierBlock(reason: SupplierBlock["reason"], now = new Date()): Promise<void> {
  const value = { reason, since: now.toISOString(), account: account() };
  const isNew = await db
    .insert(businessSettings)
    .values({ key: KEY, value })
    .onConflictDoUpdate({
      target: businessSettings.key,
      set: { value, updatedAt: now },
      setWhere: sql`${businessSettings.value} ->> 'account' <> ${value.account}`,
    })
    .returning({ key: businessSettings.key });
  if (isNew.length === 0) return;

  await alertOffice({
    type: "ai_supplier_block",
    title: "De assistent is gestopt",
    body:
      reason === "no_credit"
        ? "Het tegoed voor het taalmodel is op. Vul het aan en zet de assistent daarna weer aan."
        : "De sleutel van het taalmodel werkt niet meer. Zet er een nieuwe in, dan start de assistent weer.",
    actionUrl: "/admin/assistant",
  });
}

export async function clearSupplierBlock(): Promise<void> {
  await db.delete(businessSettings).where(eq(businessSettings.key, KEY));
}
