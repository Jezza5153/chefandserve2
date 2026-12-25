/**
 * Saves a form with settings of the business that more than one person can have open.
 *
 * Only what somebody changed on the form is written, so what a colleague saved after the form was
 * opened stays, and the answer tells what that was. Did both change the same field, then nothing is
 * saved: whoever is second has not seen the value of the first.
 */
import { eq } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { businessSettings } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { changedFields } from "@/lib/typed-fields";

type Stored = Record<string, unknown>;
/** A form as names with values. Null is an empty field. */
export type FormValues = Record<string, string | number | null>;
/** Changed by somebody else after this form was opened. */
export type ChangedMeanwhile = { field: string; was: string | number | null; now: string | number | null };

export type FormSaved =
  /** `saved` is false when there was nothing to change. What is in `meanwhile` was left as it stands. */
  | { ok: true; saved: boolean; meanwhile: ChangedMeanwhile[] }
  /** Nothing is saved: these fields were changed by both. */
  | { ok: false; clash: ChangedMeanwhile[] };

export async function saveSettingsForm(args: {
  key: string;
  /** For the log. */
  action: string;
  userId: string;
  /** Every field of the form, as typed. */
  typed: FormValues;
  /** The same fields as the form showed them. Left out: there was no form, so there is nothing to compare. */
  opened?: FormValues;
  /** Goes along with every save. */
  always?: FormValues;
  read: (stored: Stored) => FormValues;
  /** The stored value with these changes, and everything else in it as it was. */
  write: (stored: Stored, changes: FormValues) => Stored;
}): Promise<FormSaved> {
  const { key, action, userId, typed, opened, always = {}, read, write } = args;
  const stamp = await stampFromRequest({ userId, action, resource: "business_settings", resourceId: key, after: {} });

  return withTx(async (tx) => {
    await tx.insert(businessSettings).values({ key, value: {} }).onConflictDoNothing();
    const [row] = await tx
      .select({ value: businessSettings.value })
      .from(businessSettings)
      .where(eq(businessSettings.key, key))
      .for("update");
    const stored = row!.value as Stored;
    const before = read(stored);
    const now: FormValues = Object.fromEntries(Object.keys(typed).map((field) => [field, before[field] ?? null]));
    const shown = opened ?? now;

    const mine = changedFields(typed, shown) as FormValues;
    const changes = { ...changedFields(mine, now), ...changedFields(always, before) } as FormValues;
    const others = Object.keys(changedFields(now, shown)).map((field) => ({ field, was: shown[field] ?? null, now: now[field] ?? null }));
    const clash = others.filter(({ field }) => field in changes);
    if (clash.length > 0) return { ok: false, clash };

    const saved = Object.keys(changes).length > 0;
    if (saved) {
      await tx
        .update(businessSettings)
        .set({ value: write(stored, changes), updatedBy: userId, updatedAt: new Date() })
        .where(eq(businessSettings.key, key));
      const was = Object.fromEntries(Object.keys(changes).map((field) => [field, before[field] ?? null]));
      await recordAuditCore({ ...stamp, before: was, after: { ...(stamp.after as object), ...changes } }, tx);
    }
    return { ok: true, saved, meanwhile: others.filter(({ field }) => !(field in mine)) };
  });
}

/** For somebody whose save was refused. `said` is each field with its values, in words. */
export const refusedBecause = (said: string[]) =>
  `Er is niets opgeslagen. Dit is gewijzigd nadat je deze pagina opende: ${said.join("; ")}. Laad de pagina opnieuw en vul je wijziging dan nog eens in.`;

/** For the page after saving. */
export const alsoChanged = (said: string[]) =>
  `Dit is ook gewijzigd nadat je deze pagina opende: ${said.join("; ")}. Dat is zo gebleven.`;
