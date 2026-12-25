/** Tells the office that something is wrong with the assistant itself. */
import { and, eq, gt, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { createNotificationsFanOut } from "@/lib/integrations/notifications";
import { officeUserIds } from "@/lib/notifications";

/** In the bell of the office, at most once in twenty hours per type. */
export async function alertOffice(alert: {
  type: string;
  title: string;
  body: string;
  actionUrl: string;
}): Promise<void> {
  const officeIds = await officeUserIds("assistant_alert");
  if (officeIds.length === 0) return;
  const since = new Date(Date.now() - 20 * 60 * 60 * 1000);
  const recent = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        inArray(notifications.userId, officeIds),
        eq(notifications.type, alert.type),
        gt(notifications.createdAt, since),
      ),
    )
    .limit(1);
  if (recent.length === 0) await createNotificationsFanOut(officeIds, alert);
}
