/**
 * Klant self-service read-model — the data behind the KLANT portal assistant. EVERY function
 * takes a `clientId` resolved from the session (resolveClientActor → subject.entityId) and
 * queries ONLY that klant's rows. Mirrors the /client dashboard; humanised for the brain.
 */
import { and, count, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clientSubmissions, placements, ratings, shiftHours, shiftTemplates, shifts } from "@/lib/db/schema";
import { daysAgoISO } from "@/lib/domain/metrics-history";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, formatDutchDateTime } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";
import { formatPattern } from "@/lib/shift-template-format";

const STATUS_NL: Record<string, string> = {
  proposed: "wacht op chef",
  accepted: "chef komt",
  confirmed: "bevestigd",
  completed: "afgerond",
  cancelled: "geannuleerd",
  rejected: "afgewezen",
  no_show: "no-show",
};

/** The coming shifts with their chefs, those of the next 7 days with the answer of each chef, and the count confirmed. */
export async function clientMyShifts(clientId: string) {
  const now = new Date();
  const today = amsterdamDayKey(now);
  const weekEnd = amsterdamMidnightUtc(addDaysToKey(today, 7));

  // Also a shift that still waits for a chef.
  const coming = await db
    .select({ shiftId: shifts.id, start: shifts.startsAt, role: shifts.roleNeeded })
    .from(shifts)
    .where(and(eq(shifts.clientId, clientId), ne(shifts.status, "cancelled"), gte(shifts.startsAt, amsterdamMidnightUtc(today))))
    .orderBy(shifts.startsAt)
    .limit(20);
  // Only chefs who said yes: a client does not see the search for one.
  const team = await db
    .select({ shiftId: placements.shiftId, chef: chefs.fullName, status: placements.status })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(
      and(
        inArray(placements.shiftId, coming.map((s) => s.shiftId)),
        inArray(placements.status, ["accepted", "confirmed", "completed"]),
      ),
    )
    .orderBy(chefs.fullName);
  const chefsOf = (shiftId: string) => team.filter((t) => t.shiftId === shiftId);

  const [upcoming] = await db
    .select({ n: count() })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(and(eq(shifts.clientId, clientId), eq(placements.status, "confirmed"), gte(shifts.startsAt, now)));

  return {
    thisWeek: coming
      .filter((s) => s.start < weekEnd)
      .flatMap((s) =>
        chefsOf(s.shiftId)
          .filter((t) => t.status !== "completed")
          .map((t) => ({ shiftId: s.shiftId, chef: t.chef, role: formatShiftRole(s.role), when: formatDutchDateTime(s.start), status: STATUS_NL[t.status] ?? t.status })),
      ),
    upcomingConfirmed: Number(upcoming?.n ?? 0),
    diensten: coming.map((s) => ({
      shiftId: s.shiftId,
      wanneer: formatDutchDateTime(s.start),
      rol: formatShiftRole(s.role),
      chefs: chefsOf(s.shiftId).map((t) => t.chef),
    })),
  };
}

/** Hours awaiting this klant's signature + 30-day spend (approved/exported). */
export async function clientMyHours(clientId: string) {
  const toSign = await db
    .select({ shiftId: shifts.id, chef: chefs.fullName, when: shifts.startsAt })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(and(eq(shiftHours.clientId, clientId), eq(shiftHours.status, "submitted")))
    .orderBy(shifts.startsAt);

  const [spendRow] = await db
    .select({ raw: sql<string>`coalesce(sum(${shiftHours.workedMinutes}::bigint * ${shiftHours.clientRateCents}), 0)` })
    .from(shiftHours)
    .where(and(eq(shiftHours.clientId, clientId), inArray(shiftHours.status, ["admin_approved", "exported"]), gte(shiftHours.adminApprovedAt, amsterdamMidnightUtc(daysAgoISO(30)))));
  const spendEur = Number(spendRow?.raw ?? 0) / 6000;

  return {
    toSign: toSign.map((r) => ({ shiftId: r.shiftId, chef: r.chef, when: formatDutchDateTime(r.when) })),
    spend30dEur: spendEur > 0 ? `€ ${spendEur.toLocaleString("nl-NL", { maximumFractionDigits: 0 })}` : "€ 0",
    uitleg: "Besteed = de goedgekeurde uren van de laatste 30 dagen, exclusief btw, geteld op de dag van goedkeuring.",
  };
}

/** Active recurring shift templates ("vaste diensten") for this klant. */
export async function clientMyTemplates(clientId: string) {
  const rows = await db
    .select({
      role: shiftTemplates.roleNeeded,
      headcount: shiftTemplates.headcount,
      dayOfWeek: shiftTemplates.dayOfWeek,
      startsAtTime: shiftTemplates.startsAtTime,
      endsAtTime: shiftTemplates.endsAtTime,
      endsNextDay: shiftTemplates.endsNextDay,
    })
    .from(shiftTemplates)
    .where(and(eq(shiftTemplates.clientId, clientId), eq(shiftTemplates.active, true)));

  return {
    templates: rows.map((r) => ({
      role: formatShiftRole(r.role),
      headcount: r.headcount,
      pattern: formatPattern({
        dayOfWeek: r.dayOfWeek,
        startsAtTime: r.startsAtTime,
        endsAtTime: r.endsAtTime,
        endsNextDay: r.endsNextDay,
      }),
    })),
  };
}

/** Open requests awaiting planning + chefs awaiting this klant's feedback. */
export async function clientMyRequests(clientId: string) {
  const pending = await db
    .select({ id: clientSubmissions.id, role: clientSubmissions.roleRequested, date: clientSubmissions.dateNeeded })
    .from(clientSubmissions)
    .where(and(eq(clientSubmissions.clientId, clientId), eq(clientSubmissions.status, "triaged")))
    .orderBy(desc(clientSubmissions.createdAt))
    .limit(10);

  const feedback = await db
    .select({ shiftId: shifts.id, chef: chefs.fullName, when: shifts.startsAt })
    .from(shiftHours)
    .innerJoin(placements, eq(placements.id, shiftHours.placementId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .leftJoin(ratings, eq(ratings.placementId, placements.id))
    .where(and(eq(shiftHours.clientId, clientId), eq(shiftHours.status, "admin_approved"), isNull(ratings.id)))
    .orderBy(desc(shifts.startsAt))
    .limit(5);

  return {
    openRequests: pending.map((r) => ({ requestId: r.id, role: r.role ?? "Personeel-aanvraag", date: r.date ?? null })),
    awaitingFeedback: feedback.map((r) => ({ shiftId: r.shiftId, chef: r.chef, when: formatDutchDateTime(r.when) })),
  };
}
