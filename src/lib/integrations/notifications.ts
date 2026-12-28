/**
 * In-app notifications — PR-CHEF-0.
 *
 * The `notifications` table is the BELL-AND-LIST inbox for chef/klant/admin
 * AND the future source for Web Push (PR-CHEF-15).
 *
 * Rules:
 *   - createNotification() is called by every business action that needs a
 *     user to know something. Pairs naturally with sendEmail() but is its
 *     own channel.
 *   - markRead() requires ownership (the auth lookup, not form data).
 *   - A title and a text are for the reader only: neither goes to the server log.
 */

import { and, count, desc, eq, isNull, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { enqueueIntegrationEvent } from "@/lib/integrations/outbox";
import { viewingAs } from "@/lib/viewing-as";

export type CreateNotificationArgs = {
  userId: string;
  /** Stable type key (see WORKFLOW.md §4.2 for the catalogue). */
  type: string;
  title: string;
  body?: string;
  /** Where the bell click should send the user. */
  actionUrl?: string;
  entityType?: string;
  entityId?: string;
};

/** Which message was lost and for whom. The error of the database is left out: it repeats the text. */
const logLost = (what: string, type: string, userIds: string[]) =>
  console.error(`[notifications] ${what} failed: ${type} for ${userIds.join(", ")}`);

/**
 * Insert one notification row. Best-effort: failures are logged but
 * never throw, because notifications are secondary to the business
 * mutation. If the bell misses one, the email is the safety net.
 */
export async function createNotification(
  args: CreateNotificationArgs,
): Promise<{ ok: boolean; id?: string }> {
  try {
    const [row] = await db
      .insert(notifications)
      .values({
        userId: args.userId,
        type: args.type,
        title: args.title,
        body: args.body,
        actionUrl: args.actionUrl,
        entityType: args.entityType,
        entityId: args.entityId,
      })
      .returning({ id: notifications.id });
    return { ok: true, id: row.id };
  } catch {
    logLost("create", args.type, [args.userId]);
    return { ok: false };
  }
}

export type NotifyUserArgs = CreateNotificationArgs & {
  /**
   * Also deliver a Web Push to the user's devices (CHEF-14, via the outbox). A text here goes out
   * instead of `body`: a push is readable on a locked phone.
   */
  push?: boolean | string;
  /** Also deliver a WhatsApp message (CHEF-15): a Meta-approved template + params. */
  whatsapp?: { template: string; params: Record<string, string | number> };
};

/**
 * createNotification + (optional) phone delivery. The bell row is the floor
 * (best-effort, inline); when `push` is set we ALSO enqueue a web_push outbox
 * event keyed on the notification id (idempotent), which the deliver-push
 * worker sends to the user's active subscriptions. No external call inline
 * (house rule) — the enqueue is best-effort and never breaks the mutation.
 */
export async function notifyUser(args: NotifyUserArgs): Promise<{ ok: boolean; id?: string }> {
  const { push, whatsapp, ...notif } = args;
  const res = await createNotification(notif);
  if (!res.ok || !res.id) return res;
  if (push) {
    try {
      await enqueueIntegrationEvent({
        provider: "web_push",
        eventType: "notify.push",
        entityType: notif.entityType ?? "notification",
        entityId: res.id,
        payload: {
          userId: notif.userId,
          title: notif.title,
          body: typeof push === "string" ? push : (notif.body ?? ""),
          url: notif.actionUrl ?? "/chef",
          type: notif.type,
        },
        idempotencyKey: `notify.push:${res.id}`,
      });
    } catch {
      logLost("push enqueue", notif.type, [notif.userId]);
    }
  }
  if (whatsapp) {
    try {
      await enqueueIntegrationEvent({
        provider: "whatsapp",
        eventType: "notify.whatsapp",
        entityType: notif.entityType ?? "notification",
        entityId: res.id,
        payload: {
          userId: notif.userId,
          template: whatsapp.template,
          params: whatsapp.params,
          type: notif.type,
        },
        idempotencyKey: `notify.whatsapp:${res.id}`,
      });
    } catch {
      logLost("whatsapp enqueue", notif.type, [notif.userId]);
    }
  }
  return res;
}

/**
 * Insert one notification PER recipient. Used when an event fans out to a
 * routable list (e.g. all super_admins on a privacy request).
 */
export async function createNotificationsFanOut(
  userIds: string[],
  shared: Omit<CreateNotificationArgs, "userId">,
): Promise<void> {
  if (userIds.length === 0) return;
  await db
    .insert(notifications)
    .values(userIds.map((userId) => ({ ...shared, userId })))
    .catch(() => logLost("fan-out", shared.type, userIds));
}

/**
 * The messages of this person, for whoever has the screen now. The title of a reminder is what somebody
 * wrote for himself, so whoever looks along as that person cannot read it, count it or mark it as read.
 */
async function readableBy(userId: string) {
  const own = eq(notifications.userId, userId);
  const viewing = await viewingAs();
  // The other account can be closed in the meantime. Then this is the own list of whoever looked along.
  return viewing && viewing.actorUserId !== userId ? and(own, ne(notifications.type, "office_reminder")) : own;
}

/**
 * Bell-badge query — counts unread for the session user. Cheap thanks to
 * the (userId, readAt, createdAt) index.
 */
export async function getUnreadCount(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(notifications)
    .where(and(await readableBy(userId), isNull(notifications.readAt)));
  return row!.n;
}

/** Recent N notifications for the inbox drawer. */
export async function listRecent(
  userId: string,
  limit: number = 20,
): Promise<typeof notifications.$inferSelect[]> {
  return db
    .select()
    .from(notifications)
    .where(await readableBy(userId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}

/**
 * Mark one notification read. The userId check IS the auth — caller passes
 * session.user.id; we will only flip rows belonging to that user.
 */
export async function markRead(args: {
  notificationId: string;
  userId: string;
}): Promise<boolean> {
  const updated = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.id, args.notificationId),
        await readableBy(args.userId),
        isNull(notifications.readAt),
      ),
    )
    .returning({ id: notifications.id });
  return updated.length === 1;
}

/** Bulk "markeer alles gelezen" — limited to the caller's own rows. */
export async function markAllRead(userId: string): Promise<number> {
  const updated = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(await readableBy(userId), isNull(notifications.readAt)))
    .returning({ id: notifications.id });
  return updated.length;
}
