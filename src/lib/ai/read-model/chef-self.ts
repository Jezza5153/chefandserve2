/**
 * Chef self-service read-model — the data behind the CHEF portal assistant. EVERY function
 * takes a `chefId` resolved from the session (resolveChefActor → subject.entityId), and queries
 * ONLY that chef's rows. The model never supplies an id, so a chef can only ever see their own
 * data. Mirrors the /chef dashboard queries; humanised (no raw enums) for the brain.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefAvailability, chefs, clients, placements, shiftHours, shifts } from "@/lib/db/schema";
import { chefSurchargeCents } from "@/lib/domain/surcharges";
import { computeChefAmountCents, formatEuro, humanStatus } from "@/lib/hours-labels";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, formatDutchDateTime, formatDutchDay } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";

/** Upcoming confirmed/accepted shifts + open proposals awaiting this chef's answer. */
export async function chefMyShifts(chefId: string) {
  const startOfToday = amsterdamMidnightUtc(amsterdamDayKey(new Date()));

  const rows = await db
    .select({ p: placements, s: shifts, client: clients.companyName, city: shifts.city, loc: shifts.location })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(and(eq(placements.chefId, chefId), inArray(placements.status, ["proposed", "accepted", "confirmed"]), gte(shifts.startsAt, startOfToday)))
    .orderBy(shifts.startsAt);

  const proposals = rows.filter((r) => r.p.status === "proposed");
  const confirmed = rows.filter((r) => r.p.status === "accepted" || r.p.status === "confirmed");
  const shape = (r: (typeof rows)[number]) => ({
    client: r.client,
    role: formatShiftRole(r.s.roleNeeded),
    when: formatDutchDateTime(r.s.startsAt),
    where: [r.loc, r.city].filter(Boolean).join(", ") || null,
    status: r.p.status === "proposed" ? "voorgesteld (wacht op jouw antwoord)" : r.p.status === "accepted" ? "geaccepteerd (nog te bevestigen door kantoor)" : "bevestigd",
  });
  return {
    proposals: proposals.map(shape),
    confirmed: confirmed.map(shape),
    nextConfirmed: confirmed[0] ? shape(confirmed[0]) : null,
  };
}

/** Hours buckets: to log, rejected (action needed), and the money picture. */
export async function chefMyHours(chefId: string) {
  const rows = await db
    .select({ h: shiftHours, s: shifts, client: clients.companyName, surchargeCents: chefSurchargeCents })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(eq(shiftHours.chefId, chefId))
    .orderBy(desc(shifts.startsAt));

  const eur = (rs: typeof rows) =>
    formatEuro(rs.reduce((sum, { h, surchargeCents }) => sum + computeChefAmountCents(h.workedMinutes, h.chefRateCents) + surchargeCents, 0));
  const toLog = rows.filter((r) => r.h.status === "draft");
  const rejected = rows.filter((r) => r.h.status === "client_rejected" || r.h.status === "admin_rejected");
  const inControle = rows.filter((r) => r.h.status === "submitted" || r.h.status === "client_signed");
  const approved = rows.filter((r) => r.h.status === "admin_approved" || r.h.status === "exported");

  const shape = (r: (typeof rows)[number]) => ({
    client: r.client,
    role: formatShiftRole(r.s.roleNeeded),
    when: formatDutchDateTime(r.s.startsAt),
    status: humanStatus(r.h.status, "chef"),
  });
  return {
    toLog: toLog.map(shape),
    // The same words the chef reads on the hours page.
    rejected: rejected.map((r) => ({ ...shape(r), reason: r.h.status === "client_rejected" ? r.h.clientNotes : r.h.adminNotes })),
    money: { teOntvangen: eur(approved), inControle: eur(inControle), afgekeurd: eur(rejected) },
  };
}

/** Availability the chef has submitted going forward — "heb ik m'n beschikbaarheid door?". */
export async function chefMyAvailability(chefId: string) {
  // The date column holds 00:00 UTC of the Dutch day.
  const todayKey = amsterdamDayKey(new Date());
  const today = new Date(todayKey);
  const in14 = new Date(addDaysToKey(todayKey, 14));

  const rows = await db
    .select({ date: chefAvailability.date, available: chefAvailability.available })
    .from(chefAvailability)
    .where(and(eq(chefAvailability.chefId, chefId), gte(chefAvailability.date, today)))
    .orderBy(chefAvailability.date);

  const availableDates = rows.filter((r) => r.available);
  const next = availableDates[0]?.date ?? null;
  return {
    futureEntries: rows.length,
    availableCount: availableDates.length,
    blockedCount: rows.length - availableDates.length,
    nextAvailable: next ? formatDutchDay(next, { weekday: "long", day: "numeric", month: "long" }) : null,
    hasUpcomingTwoWeeks: rows.some((r) => new Date(r.date) <= in14),
  };
}

/** Profile + onboarding status — "what's still missing so I can be planned + paid". */
export async function chefMyProfile(chefId: string) {
  const [c] = await db
    .select({
      name: chefs.fullName,
      vakniveau: chefs.vakniveau,
      onboardingStatus: chefs.onboardingStatus,
      city: chefs.city,
      phone: chefs.phone,
      hasIban: chefs.ibanEncrypted,
      hasBsn: chefs.bsnEncrypted,
      idType: chefs.idType,
    })
    .from(chefs)
    .where(eq(chefs.id, chefId))
    .limit(1);
  if (!c) return null;
  const missing: string[] = [];
  if (!c.hasIban) missing.push("IBAN (voor uitbetaling)");
  if (!c.hasBsn) missing.push("BSN");
  if (!c.idType) missing.push("ID-bewijs");
  if (!c.phone) missing.push("telefoonnummer");
  const onboarding =
    c.onboardingStatus === "submitted" ? "afgerond" : c.onboardingStatus === "in_progress" ? "nog niet af" : "nog niet gestart";
  return {
    name: c.name,
    vakniveau: formatShiftRole(c.vakniveau),
    city: c.city,
    onboarding,
    missing,
  };
}

/* ----- wave PR-9 additions: own documents + own rating average ----- */

/** Own documents with expiry — the chef's self-serve "wanneer verloopt m'n certificaat?". */
export async function chefMyDocuments(chefId: string) {
  const { and, isNull, eq } = await import("drizzle-orm");
  const { chefDocuments } = await import("@/lib/db/schema");
  const rows = await db
    .select({
      type: chefDocuments.type,
      filename: chefDocuments.filename,
      expiresAt: chefDocuments.expiresAt,
      verifiedAt: chefDocuments.verifiedAt,
    })
    .from(chefDocuments)
    .where(and(eq(chefDocuments.chefId, chefId), isNull(chefDocuments.deletedAt)));
  const soon = addDaysToKey(amsterdamDayKey(new Date()), 60);
  return rows.map((r) => ({
    type: r.type,
    filename: r.filename,
    expiresAt: r.expiresAt ? formatDutchDay(r.expiresAt, { day: "numeric", month: "long", year: "numeric" }) : null,
    verified: r.verifiedAt != null,
    expiringSoon: r.expiresAt != null && amsterdamDayKey(r.expiresAt) <= soon,
  }));
}

/** Own rating AVERAGE only, with the same numbers and the same minimum as the portal shows. */
export async function chefMyRating(chefId: string): Promise<{ count: number; average: number | null }> {
  const { getChefSummaryForChef } = await import("@/lib/domain/ratings");
  const { ratingCount, averageRating } = await getChefSummaryForChef(chefId);
  return { count: ratingCount, average: averageRating == null ? null : Number(averageRating.toFixed(1)) };
}
