/**
 * Klant shift-detail read-model — one shift's picture for the KLANT assistant ("wie staat er
 * woensdag op de dienst?"). Mirrors the owner shiftDetailForAi but is OWN-DATA-SCOPED and
 * AVG-tighter:
 *   - WHERE shift.clientId = the asking klant → returns null for any other shift (no IDOR).
 *   - NEVER exposes the internal shift.notes (owner-only) or the rate of the chef — only the
 *     klant-facing whenDescription, and the rate this klant agreed to.
 *   - Counts ONLY client_visible comments (the hard rule: klant reads go through the
 *     client_visible lens, never internal/chef_visible).
 * All statuses are Dutch labels (never the raw enum).
 */
import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { placementComments, placements, shifts } from "@/lib/db/schema";
import {
  cancelCostsShown,
  cancellationCostForShift,
  cancellationCostText,
  OFFICE_CONFIRMS,
} from "@/lib/domain/cancellation-cost";
import { clientAgreement, clientPlacements, isAgreed } from "@/lib/domain/client-shifts";
import { formatDutchRange } from "@/lib/dutch-time";
import { humanStatus } from "@/lib/hours-labels";
import { formatChefRole } from "@/lib/labels";

const SHIFT_STATUS_NL: Record<string, string> = {
  request: "aanvraag", open: "open", filled: "ingevuld", completed: "afgerond", cancelled: "geannuleerd",
};
const PLACEMENT_STATUS_NL: Record<string, string> = {
  proposed: "voorgesteld", accepted: "geaccepteerd", rejected: "afgewezen", confirmed: "bevestigd",
  cancelled: "geannuleerd", no_show: "no-show", completed: "afgerond",
};
const SAID_YES = new Set(["accepted", "confirmed", "completed"]);

export async function clientShiftDetail(clientId: string, shiftId: string) {
  // Ownership IS the lookup — scope by the asking klant; any other shift returns null.
  const [shift] = await db
    .select({
      status: shifts.status,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      role: shifts.roleNeeded,
      headcount: shifts.headcount,
      whenDescription: shifts.whenDescription,
    })
    .from(shifts)
    .where(and(eq(shifts.id, shiftId), eq(shifts.clientId, clientId)))
    .limit(1);
  if (!shift) return null;

  const now = new Date();
  const canCancel = shift.status !== "cancelled" && shift.startsAt > now;
  const [byShift, visibleComments, cost] = await Promise.all([
    clientPlacements([shiftId]),
    // ONLY client_visible comments — never internal/chef_visible (AVG hard rule).
    db
      .select({ id: placementComments.id })
      .from(placementComments)
      .innerJoin(placements, eq(placements.id, placementComments.placementId))
      .where(and(eq(placements.shiftId, shiftId), eq(placementComments.visibility, "client_visible"))),
    canCancel && cancelCostsShown() ? cancellationCostForShift(shiftId, clientId, now) : null,
  ]);
  const rows = (byShift.get(shiftId) ?? []).reverse();

  // Klanten only ever see chefs that are actually committed to them — hide proposed/
  // rejected/draft churn (those are internal matching state).
  const team = rows
    .filter((r) => SAID_YES.has(r.status))
    .map((r) => {
      const agreed = clientAgreement(r);
      return {
        chef: r.chefName,
        status: PLACEMENT_STATUS_NL[r.status] ?? "onbekend",
        uren: r.hoursStatus ? humanStatus(r.hoursStatus, "klant") : null,
        ...(agreed && {
          tarief: agreed.rate,
          bevestigdOp: agreed.confirmedOn,
          algemeneVoorwaarden: agreed.termsVersion && `versie ${agreed.termsVersion}`,
        }),
      };
    });
  // As filledPlaces in report-definitions.ts.
  const filled = Math.min(rows.filter(isAgreed).length, shift.headcount);

  return {
    wanneer: formatDutchRange(shift.startsAt, shift.endsAt, { weekday: "long", day: "numeric", month: "long" }),
    rol: formatChefRole(shift.role ?? null),
    status: SHIFT_STATUS_NL[shift.status] ?? "onbekend",
    bezetting: `${filled}/${shift.headcount}`,
    open: shift.headcount - filled,
    omschrijving: shift.whenDescription?.trim() || null,
    team,
    opmerkingen: visibleComments.length,
    ...(cost && { nuAnnuleren: `${cancellationCostText(cost)} ${OFFICE_CONFIRMS}` }),
  };
}
