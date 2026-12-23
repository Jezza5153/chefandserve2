/**
 * Shift detail read-model — one shift's full operational picture for the owner assistant:
 * the dienst facts, who's on it (placements + their status), the bezetting (filled/headcount),
 * and the hours status per placement. Read-only.
 *
 * All statuses come out as DUTCH LABELS (never the raw enum — the #91 lesson): the assistant
 * has the right words and can't leak `confirmed` / `client_signed` into an answer.
 */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, placementComments, placements, shiftHours, shifts } from "@/lib/db/schema";
import { arrivalTrustEnabled } from "@/lib/domain/arrival";
import { reportsOfShift, shiftSignalsEnabled } from "@/lib/domain/shift-signals";
import { formatDutchRange } from "@/lib/dutch-time";
import { humanStatus } from "@/lib/hours-labels";
import { formatChefRole } from "@/lib/labels";

const SHIFT_STATUS_NL: Record<string, string> = {
  request: "aanvraag", open: "open", filled: "ingevuld", completed: "afgerond", cancelled: "geannuleerd",
};
export const PLACEMENT_STATUS_NL: Record<string, string> = {
  proposed: "voorgesteld", accepted: "geaccepteerd", rejected: "afgewezen", confirmed: "bevestigd",
  cancelled: "geannuleerd", no_show: "no-show", completed: "afgerond", draft: "concept",
};
/** As filledPlaces in report-definitions.ts. */
const FILLED = new Set(["confirmed", "completed"]);
const COMING = new Set(["accepted", "confirmed"]);
/** From this long before the start it means something that nobody reported in. */
const EXPECTED_BEFORE_MS = 2 * 3_600_000;
const NOTHING_HEARD = "nog niets gehoord (dat zegt niet dat de chef er niet is)";

export async function shiftDetailForAi(shiftId: string, now = new Date()) {
  const [shift] = await db
    .select({
      status: shifts.status,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      role: shifts.roleNeeded,
      headcount: shifts.headcount,
      whenDescription: shifts.whenDescription,
      notes: shifts.notes,
      clientId: shifts.clientId,
      clientName: clients.companyName,
    })
    .from(shifts)
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, shiftId))
    .limit(1);
  if (!shift) return null;

  const [rows, hoursRows, commentCount, reports] = await Promise.all([
    db
      .select({ status: placements.status, chefId: chefs.id, chef: chefs.fullName, placementId: placements.id })
      .from(placements)
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .where(eq(placements.shiftId, shiftId))
      .orderBy(chefs.fullName, placements.id),
    db
      .select({ id: shiftHours.id, placementId: shiftHours.placementId, status: shiftHours.status })
      .from(shiftHours)
      .where(eq(shiftHours.shiftId, shiftId)),
    db
      .select({ id: placementComments.id })
      .from(placementComments)
      .innerJoin(placements, eq(placements.id, placementComments.placementId))
      .where(eq(placements.shiftId, shiftId)),
    reportsOfShift(shiftId),
  ]);

  const hoursByPlacement = new Map(hoursRows.map((h) => [h.placementId, h]));
  const filled = Math.min(rows.filter((r) => FILLED.has(r.status)).length, shift.headcount);

  const near = shift.startsAt.getTime() - EXPECTED_BEFORE_MS <= now.getTime() && now < shift.endsAt;
  const canReport = shiftSignalsEnabled() || arrivalTrustEnabled();

  const team = rows.map((r) => {
    const hours = hoursByPlacement.get(r.placementId);
    const quiet = near && canReport && COMING.has(r.status) ? [NOTHING_HEARD] : null;
    return {
      chef: r.chef,
      chefId: r.chefId,
      placementId: r.placementId,
      hoursId: hours?.id ?? null,
      status: PLACEMENT_STATUS_NL[r.status] ?? r.status,
      uren: hours ? humanStatus(hours.status) : null,
      gemeld: reports.get(r.chefId) ?? quiet,
    };
  });

  return {
    shiftId,
    clientId: shift.clientId,
    klant: shift.clientName ?? "—",
    wanneer: formatDutchRange(shift.startsAt, shift.endsAt, { weekday: "long", day: "numeric", month: "long" }),
    rol: formatChefRole(shift.role ?? null),
    status: SHIFT_STATUS_NL[shift.status] ?? shift.status,
    bezetting: `${filled}/${shift.headcount}`,
    open: shift.headcount - filled,
    omschrijving: [shift.whenDescription, shift.notes].filter((x) => x && x.trim()).join(" · ") || null,
    team,
    /** Only around the shift: chefs have no button for it now. */
    ...(near && !canReport && { melden: "Chefs kunnen in de app niet melden dat ze onderweg of er zijn: dat staat uit. Bel om het te weten." }),
    opmerkingen: commentCount.length,
  };
}
