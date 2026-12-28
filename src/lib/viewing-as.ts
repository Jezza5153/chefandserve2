/**
 * The cookies of "Bekijk als", and the one answer to who looks along as whom.
 * `domain/impersonation.ts` starts and ends it.
 *
 * The cookies live an hour and a browser can change hands in that hour. So they count only for the
 * login that started it: for anybody else there is no looking along, nothing is blocked, and no work is
 * written down on the name of whoever sat there before.
 */
import { cookies } from "next/headers";

import { auth } from "@/lib/auth";

export const VIEW_AS_TARGET = "cs_impersonate_target";
export const VIEW_AS_ACTOR = "cs_impersonate_actor";
export const VIEW_AS_SID = "cs_impersonate_sid";

export type ViewingAs = {
  targetUserId: string;
  actorUserId: string;
  /** Shared by every line in the audit log between start and stop. */
  sessionId: string | null;
};

/**
 * Null when nobody looks along, also outside a request. `loginUserId` is the person who logged in, not
 * whoever they look along as; leave it out and the login is looked up.
 */
export async function viewingAs(loginUserId?: string): Promise<ViewingAs | null> {
  let store: Awaited<ReturnType<typeof cookies>>;
  try {
    store = await cookies();
  } catch {
    return null; // a worker or a script
  }
  const targetUserId = store.get(VIEW_AS_TARGET)?.value;
  const actorUserId = store.get(VIEW_AS_ACTOR)?.value;
  if (!targetUserId || !actorUserId) return null;

  const me = loginUserId ?? (await auth())?.user?.id;
  return me === actorUserId ? { targetUserId, actorUserId, sessionId: store.get(VIEW_AS_SID)?.value ?? null } : null;
}
