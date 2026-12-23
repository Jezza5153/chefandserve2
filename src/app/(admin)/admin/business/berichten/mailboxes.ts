import type { Session } from "next-auth";

import { inboundForViewer, type InboundAdminRow } from "@/lib/domain/inbound";
import { viewerInboxFilter } from "@/lib/domain/inboxes";
import { hasPermission, hasRole } from "@/lib/permissions";

/**
 * Inbox access (roles ≠ inboxes): super_admin sees all; otherwise only the viewer's inboxes
 * (owners also see mail matching no configured inbox — the stray-mail safety net).
 */
export const mailboxesOf = (session: Session) =>
  viewerInboxFilter(session.user.id, {
    superAdmin: hasRole(session, "super_admin"),
    owner: hasRole(session, "owner", "super_admin"),
  });

/** One mail for somebody who may open Berichten and that mailbox. Null: not for them, or not there. */
export async function mailFor(session: Session, id: string): Promise<InboundAdminRow | null> {
  if (!(await hasPermission(session, "clients", "read"))) return null;
  return inboundForViewer({ id, viewer: await mailboxesOf(session) });
}
