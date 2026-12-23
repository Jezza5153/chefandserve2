/**
 * Klant shift change/cancel request queue — the owner's approval inbox for converted shifts.
 * A hotel asking to change or cancel a confirmed dienst lands here as a REQUEST (the owner
 * decides; never instant). Read-only; returns the requestId so the decide tool can act on it.
 * Soonest-shift-first (urgency). Owner-gated.
 */
import { asc, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, clientShiftChangeRequests, shifts } from "@/lib/db/schema";
import { shownCostText } from "@/lib/domain/cancellation-cost";
import { formatDutchDay, formatDutchRange } from "@/lib/dutch-time";
import { formatChefRole } from "@/lib/labels";

const KIND_NL: Record<string, string> = { change: "wijziging", cancel: "annulering" };
const STATUS_NL: Record<string, string> = { pending: "open", in_progress: "in behandeling", approved: "goedgekeurd", rejected: "afgewezen" };

export async function pendingShiftChangeRequestsForAi(limit: number) {
  const rows = await db
    .select({
      id: clientShiftChangeRequests.id,
      shiftId: clientShiftChangeRequests.shiftId,
      clientId: clientShiftChangeRequests.clientId,
      kind: clientShiftChangeRequests.kind,
      reason: clientShiftChangeRequests.reason,
      shownPercent: clientShiftChangeRequests.shownCostPercent,
      shownCents: clientShiftChangeRequests.shownCostCents,
      status: clientShiftChangeRequests.status,
      createdAt: clientShiftChangeRequests.createdAt,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
      role: shifts.roleNeeded,
      client: clients.companyName,
    })
    .from(clientShiftChangeRequests)
    .innerJoin(shifts, eq(shifts.id, clientShiftChangeRequests.shiftId))
    .leftJoin(clients, eq(clients.id, clientShiftChangeRequests.clientId))
    .where(inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]))
    .orderBy(asc(shifts.startsAt))
    .limit(limit);

  return rows.map((r) => ({
    requestId: r.id,
    shiftId: r.shiftId,
    clientId: r.clientId,
    soort: KIND_NL[r.kind] ?? r.kind,
    status: STATUS_NL[r.status] ?? r.status,
    klant: r.client ?? "—",
    dienst: `${formatDutchRange(r.shiftStart, r.shiftEnd)} (${formatChefRole(r.role ?? null)})`,
    reden: r.reason,
    /** What the client read before sending; null when no costs were shown. */
    kostenGetoondAanKlant: shownCostText({ percent: r.shownPercent, cents: r.shownCents }),
    aangevraagd: formatDutchDay(r.createdAt, { day: "numeric", month: "long" }),
  }));
}
