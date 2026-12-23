/** Putting back what the assistant did in the planning. */
import { and, eq, ne, notInArray } from "drizzle-orm";

import { undoKind, type AnyUndoKind } from "@/lib/ai/runtime/undo/kind";
import { db } from "@/lib/db/client";
import { escalations, placements, shifts, type UndoStep } from "@/lib/db/schema";
import type { TakenConcept } from "@/lib/domain/concept-rows";
import { reopenEscalation } from "@/lib/domain/emergencies";
import { draftPlacement } from "@/lib/domain/matching";
import { removeDraftPlacement } from "@/lib/domain/roster-publish";
import { takeShiftBack } from "@/lib/domain/shift-cancel";

const RIGHT = { resource: "shifts", action: "write" } as const;
const together = (n: number) => `${n} concepten`;

/** `name`: "Jo Kok op vrijdag 8 januari om 18:00 bij Hotel Noord". */
export const conceptPutStep = ({ placementId, name }: { placementId: string; name: string }): UndoStep => ({
  kind: "concept_put",
  data: { placementId },
  label: name,
});
export const conceptTakenStep = ({ shiftId, chefId, matchScore }: TakenConcept, name: string): UndoStep => ({
  kind: "concept_taken",
  data: { shiftId, chefId, matchScore } satisfies TakenStep,
  label: name,
});
type TakenStep = Pick<TakenConcept, "shiftId" | "chefId" | "matchScore">;

/** `name`: "vrijdag 8 januari om 18:00 bij Hotel Noord". */
export const shiftMadeStep = (shiftId: string, name: string): UndoStep => ({ kind: "shift_made", data: { shiftId }, label: `de dienst van ${name}` });
export const escalationClosedStep = (escalationId: string): UndoStep => ({ kind: "escalation_closed", data: { escalationId }, label: "het afsluiten van het spoedgeval" });

export const planningUndo: Record<string, AnyUndoKind> = {
  // Still a concept, and put there by this person.
  concept_put: undoKind<{ placementId: string }>({
    right: RIGHT,
    together,
    still: async ({ placementId }, userId) =>
      (await db.$count(placements, and(eq(placements.id, placementId), eq(placements.status, "draft"), eq(placements.proposedBy, userId)))) === 1,
    back: async ({ placementId }, userId) => (await removeDraftPlacement({ placementId, actorUserId: userId, by: userId })).length === 1,
  }),
  // Each of these looks for itself, in the same step, whether it is still as it was left.
  shift_made: undoKind<{ shiftId: string }>({
    right: RIGHT,
    together: (n) => `${n} diensten`,
    still: async ({ shiftId }) => (await db.$count(shifts, and(eq(shifts.id, shiftId), eq(shifts.status, "open")))) === 1,
    back: ({ shiftId }, userId) => takeShiftBack({ shiftId, actorUserId: userId }),
  }),
  escalation_closed: undoKind<{ escalationId: string }>({
    right: RIGHT,
    still: async ({ escalationId }) => (await db.$count(escalations, and(eq(escalations.id, escalationId), notInArray(escalations.status, ["open", "in_progress"])))) === 1,
    back: ({ escalationId }, userId) => reopenEscalation({ escalationId, actorUserId: userId }),
  }),
  // With the checks of now: a place that was taken since then stays taken.
  concept_taken: undoKind<TakenStep>({
    right: RIGHT,
    together,
    still: async ({ shiftId, chefId }) => {
      const [[shift], here] = await Promise.all([
        db.select({ startsAt: shifts.startsAt }).from(shifts).where(and(eq(shifts.id, shiftId), ne(shifts.status, "cancelled"))),
        db.$count(placements, and(eq(placements.shiftId, shiftId), eq(placements.chefId, chefId), notInArray(placements.status, ["rejected", "cancelled"]))),
      ]);
      return shift !== undefined && shift.startsAt > new Date() && here === 0;
    },
    back: async ({ shiftId, chefId, matchScore }, userId) =>
      (await draftPlacement(shiftId, chefId, { proposedBy: userId, onlyIfFree: true, ...(matchScore !== null && { matchScore }) })).status === "draft",
  }),
};
