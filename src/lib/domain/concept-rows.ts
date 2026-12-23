/**
 * There is one row for a chef on a shift. A concept over an older refusal or cancellation writes over it,
 * so the older answer is kept in `before_draft` as long as the concept is there. When the concept goes,
 * that answer comes back; without one the row goes.
 */
import { and, asc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";

import type { TxConn } from "@/lib/db/tx";
import { placements, users, type PlacementBeforeDraft } from "@/lib/db/schema";

const old = placements.beforeDraft;

/** What `before_draft` becomes when a concept is written over this row. A concept over a concept keeps what it had. */
export const keptAnswer = sql<PlacementBeforeDraft>`case when ${placements.status} = 'draft' then ${old} else jsonb_build_object(
  'status', ${placements.status}, 'proposedBy', ${placements.proposedBy}, 'matchScore', ${placements.matchScore},
  'notes', ${placements.notes}, 'respondedAt', ${placements.respondedAt}, 'confirmedAt', ${placements.confirmedAt},
  'cancelledAt', ${placements.cancelledAt}, 'completedAt', ${placements.completedAt}, 'changedFrom', ${placements.changedFrom}
) end`;

/** Gives the concepts among these rows their older answer back. Returns the ids of those that had one. */
export async function putAnswersBack(tx: TxConn, which: SQL): Promise<string[]> {
  const rows = await tx
    .update(placements)
    .set({
      status: sql`(${old} ->> 'status')::placement_status`,
      // Somebody whose login was removed since then is no longer there to point to.
      proposedBy: sql`(select ${users.id} from ${users} where ${users.id} = ${old} ->> 'proposedBy')`,
      matchScore: sql`(${old} ->> 'matchScore')::int`,
      notes: sql`${old} ->> 'notes'`,
      respondedAt: sql`(${old} ->> 'respondedAt')::timestamptz`,
      confirmedAt: sql`(${old} ->> 'confirmedAt')::timestamptz`,
      cancelledAt: sql`(${old} ->> 'cancelledAt')::timestamptz`,
      completedAt: sql`(${old} ->> 'completedAt')::timestamptz`,
      changedFrom: sql`nullif(${old} -> 'changedFrom', 'null'::jsonb)`,
      beforeDraft: null,
      updatedAt: new Date(),
    })
    .where(and(which, eq(placements.status, "draft"), isNotNull(old)))
    .returning({ id: placements.id });
  return rows.map(({ id }) => id);
}

/** A concept that was taken off. */
export type TakenConcept = { placementId: string; shiftId: string; chefId: string; matchScore: number | null };

/** Takes the concepts among these rows off the board. An offer or a yes is never touched. */
export async function takeConceptsOff(tx: TxConn, which: SQL): Promise<TakenConcept[]> {
  const { id: placementId, shiftId, chefId, matchScore } = placements;
  const taken = await tx
    .select({ placementId, shiftId, chefId, matchScore })
    .from(placements)
    .where(and(which, eq(placements.status, "draft")))
    .orderBy(asc(placementId))
    .for("update");
  if (taken.length === 0) return [];
  const those = inArray(placementId, taken.map((row) => row.placementId));
  await putAnswersBack(tx, those);
  await tx.delete(placements).where(and(those, eq(placements.status, "draft")));
  return taken;
}
