/**
 * /client/notifications — klant in-app inbox (PR-CHEF-9) + mail-voorkeuren (PR-K2-7).
 */

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { NotificationsPage } from "@/components/NotificationsPage";
import { PushOptIn } from "@/components/chef/PushOptIn";
import { db } from "@/lib/db/client";
import { notificationPrefs } from "@/lib/db/schema";
import { CLIENT_NOTIFICATION_PREFS } from "@/lib/domain/client-recipients";
import { isImpersonating } from "@/lib/domain/impersonation";
import { subscribePush } from "@/lib/domain/push-subscriptions";
import { env } from "@/lib/env";
import { getUnreadCount, listRecent, markAllRead, markRead } from "@/lib/integrations";
import { setPrefs } from "@/lib/integrations/prefs";
import { requireAuth } from "@/lib/permissions";
import { answerUrl, PORTAL_ANSWERS, shownAnswer, type Answer } from "@/lib/portal-answers";

import { ClientNotificationPrefs } from "./ClientNotificationPrefs";

export const metadata = { title: "Meldingen" };
export const dynamic = "force-dynamic";

const PAGE = "/client/notifications";
const ANSWERS = {
  saved: { tone: "done", text: "Je mail-voorkeuren zijn opgeslagen." },
  viewing_as: PORTAL_ANSWERS.viewing_as,
} as const satisfies Record<string, Answer>;

async function markReadAction(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const id = String(formData.get("notificationId") ?? "");
  if (!id) return;
  await markRead({ notificationId: id, userId: session.user.id });
  revalidatePath("/client/notifications");
  revalidatePath("/client");
}

async function markAllReadAction() {
  "use server";
  const session = await requireAuth();
  await markAllRead(session.user.id);
  revalidatePath("/client/notifications");
  revalidatePath("/client");
}

async function subscribePushAction(sub: {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string;
}) {
  "use server";
  const session = await requireAuth();
  await subscribePush({ userId: session.user.id, ...sub });
}

export default async function ClientNotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const session = await requireAuth(PAGE);
  const answer = shownAnswer(ANSWERS, await searchParams);
  const [rows, unreadCount, prefRow] = await Promise.all([
    listRecent(session.user.id, 50),
    getUnreadCount(session.user.id),
    db
      .select({ prefs: notificationPrefs.prefs })
      .from(notificationPrefs)
      .where(eq(notificationPrefs.userId, session.user.id))
      .limit(1),
  ]);

  const stored = (prefRow[0]?.prefs ?? {}) as Record<string, boolean>;
  const current: Record<string, boolean> = {};
  for (const { event } of CLIENT_NOTIFICATION_PREFS) {
    current[event] = stored[event] !== false; // default on (V1 always-on)
  }

  async function savePrefsAction(formData: FormData) {
    "use server";
    const me = await requireAuth();
    if (await isImpersonating()) redirect(answerUrl(PAGE, ANSWERS, "viewing_as"));
    // Only what was changed on this page as it was opened: another tab may have saved the rest since.
    const changed = Object.entries(current).filter(([event, on]) => formData.has(`pref_${event}`) !== on);
    if (changed.length > 0) {
      await setPrefs(me.user.id, Object.fromEntries(changed.map(([event, on]) => [event, !on])));
    }
    redirect(answerUrl(PAGE, ANSWERS, "saved"));
  }

  const vapidKey =
    env.WEB_PUSH_ENABLED === "true" && env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
      ? env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
      : null;

  return (
    <>
      {answer ? (
        <p
          role={answer.tone === "refused" ? "alert" : "status"}
          className={`mb-6 rounded border px-4 py-2 text-sm ${
            answer.tone === "refused"
              ? "border-burgundy/30 bg-burgundy/5 text-burgundy"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          }`}
        >
          {answer.text}
        </p>
      ) : null}
      {vapidKey ? (
        <PushOptIn
          vapidKey={vapidKey}
          subscribeAction={subscribePushAction}
          idleText="Zet meldingen aan en je krijgt een seintje op je telefoon zodra een chef is bevestigd of er uren klaarstaan om te tekenen."
          grantedText="✓ Meldingen staan aan. Je krijgt een seintje op je telefoon bij een bevestigde chef of uren die je moet tekenen."
        />
      ) : null}
      <NotificationsPage
        rows={rows}
        markReadAction={markReadAction}
        markAllReadAction={markAllReadAction}
        unreadCount={unreadCount}
      />
      <ClientNotificationPrefs
        categories={CLIENT_NOTIFICATION_PREFS.map((c) => ({
          event: c.event,
          label: c.label,
          description: c.description,
        }))}
        current={current}
        saveAction={savePrefsAction}
      />
    </>
  );
}
