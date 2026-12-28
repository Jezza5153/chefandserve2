/**
 * A chef who had said yes does not come: ill, not turned up, or something else. The shift page and the
 * assistant both come here.
 *
 * The reason goes into the log. It counts for the reliability of the chef only when the chef is why:
 * "anders" can be a client who moved the shift or a mistake of ours.
 */
import { eq } from "drizzle-orm";

import { recordAuditFromRequest } from "@/lib/audit";
import { recordChefEvent } from "@/lib/chef-events";
import { db } from "@/lib/db/client";
import { placements } from "@/lib/db/schema";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import type { ShiftNewsReport } from "@/lib/domain/shift-news";

export const DROP_OUT_REASONS = { ziek: "ziek", no_show: "niet gekomen", anders: "andere reden" } as const;
export type DropOutReason = keyof typeof DROP_OUT_REASONS;
export const isDropOutReason = (value: string): value is DropOutReason => Object.hasOwn(DROP_OUT_REASONS, value);
export const countsAgainstChef = (reason: DropOutReason): boolean => reason !== "anders";

const NOTE_MAX = 300;

/** False: this chef had not said yes, or somebody was just before us. Then nothing happened. */
export async function chefDropsOut(args: {
  placementId: string;
  reason: DropOutReason;
  note?: string;
  actorUserId: string;
}): Promise<{ ok: true; news?: ShiftNewsReport } | { ok: false }> {
  const { placementId, reason, actorUserId } = args;
  const note = args.note?.trim().slice(0, NOTE_MAX);
  const [found] = await db
    .select({ chefId: placements.chefId, status: placements.status })
    .from(placements)
    .where(eq(placements.id, placementId));
  if (found?.status !== "accepted" && found?.status !== "confirmed") return { ok: false };

  const res = await transitionPlacement({
    placementId,
    newStatus: "cancelled",
    actorUserId,
    expectedStatus: found.status,
    noShow: reason === "no_show",
  });
  if (!res.ok || !res.changed) return { ok: false };

  const why = { reason, ...(note && { note }) };
  await recordAuditFromRequest({
    userId: actorUserId,
    action: "placements.chef_valt_uit",
    resource: "placements",
    resourceId: placementId,
    after: why,
  });
  if (countsAgainstChef(reason)) {
    await recordChefEvent({
      chefId: found.chefId,
      eventType: "shift_cancelled_by_chef",
      entityType: "placement",
      entityId: placementId,
      payload: { ...why, recordedBy: "office" },
    });
  }
  return { ok: true, news: res.news };
}
