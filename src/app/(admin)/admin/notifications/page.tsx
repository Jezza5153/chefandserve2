/**
 * /admin/notifications — admin in-app inbox (PR-CHEF-9).
 */

import { revalidatePath } from "next/cache";

import { NotificationsPage } from "@/components/NotificationsPage";
import { getUnreadCount, listRecent, markAllRead, markRead } from "@/lib/integrations";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { mayOpen } from "@/lib/rbac/catalog";

export const metadata = { title: "Meldingen", robots: { index: false } };
export const dynamic = "force-dynamic";

async function markReadAction(formData: FormData) {
  "use server";
  const session = await requirePermission("notifications", "read");
  const id = String(formData.get("notificationId") ?? "");
  if (!id) return;
  await markRead({ notificationId: id, userId: session.user.id });
  revalidatePath("/admin/notifications");
  revalidatePath("/admin/business");
}

async function markAllReadAction() {
  "use server";
  const session = await requirePermission("notifications", "read");
  await markAllRead(session.user.id);
  revalidatePath("/admin/notifications");
  revalidatePath("/admin/business");
}

export default async function AdminNotificationsPage() {
  const session = await requirePermission("notifications", "read");
  const [rights, rows, unreadCount] = await Promise.all([
    effectivePermissionKeys(session),
    listRecent(session.user.id, 50),
    getUnreadCount(session.user.id),
  ]);
  return (
    <>
      {session.user.impersonator ? (
        <p className="mb-6 rounded border border-ink-200 bg-bg-gray px-4 py-2 text-sm text-ink-700">
          Je kijkt met iemand mee. Herinneringen aan de eigen taken en afspraken van die persoon staan hier niet bij.
        </p>
      ) : null}
      <NotificationsPage
        rows={rows}
        markReadAction={markReadAction}
        markAllReadAction={markAllReadAction}
        unreadCount={unreadCount}
        mayOpen={(href) => mayOpen(href, rights)}
      />
    </>
  );
}
