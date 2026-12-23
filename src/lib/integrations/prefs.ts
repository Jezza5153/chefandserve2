/**
 * What somebody does not want to hear: `notification_prefs`, one row per person.
 *
 * The keys: a client's own mails (`CLIENT_NOTIFICATION_PREFS`), `push:<type>` and `whatsapp:<type>`
 * for the phone, and the events of the office, which `src/lib/notifications.ts` reads itself.
 * No row, or a key that is not in it: the message is sent.
 */

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { notificationPrefs } from "@/lib/db/schema";

export async function shouldSendToUser(
  userId: string,
  eventKey: string,
): Promise<boolean> {
  const [row] = await db
    .select({ prefs: notificationPrefs.prefs })
    .from(notificationPrefs)
    .where(eq(notificationPrefs.userId, userId))
    .limit(1);
  if (!row) return true;
  const prefs = (row.prefs ?? {}) as Record<string, boolean>;
  // Suppress only when explicitly false. undefined/true → send.
  return prefs[eventKey] !== false;
}

export async function setPref(args: {
  userId: string;
  eventKey: string;
  enabled: boolean;
}): Promise<void> {
  await setPrefs(args.userId, { [args.eventKey]: args.enabled });
}

/** One statement, and only these switches: whatever else is saved at the same moment stays. */
export async function setPrefs(userId: string, switches: Record<string, boolean>): Promise<void> {
  await db
    .insert(notificationPrefs)
    .values({ userId, prefs: switches })
    .onConflictDoUpdate({
      target: notificationPrefs.userId,
      set: { prefs: sql`${notificationPrefs.prefs} || excluded.prefs`, updatedAt: new Date() },
    });
}
