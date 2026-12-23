/**
 * Chef self-service read-model — the data behind the CHEF portal assistant. EVERY function
 * takes a `chefId` resolved from the session (resolveChefActor → subject.entityId), and queries
 * ONLY that chef's rows. The model never supplies an id, so a chef can only ever see their own
 * data. Mirrors the /chef dashboard queries; humanised (no raw enums) for the brain.
 */
import { and, desc, eq, gt, gte, inArray, isNull, or } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefAvailability, chefDocuments, clients, placements, shiftHours, shifts } from "@/lib/db/schema";
import { DOCUMENT_LABELS, isIdentityPaper } from "@/lib/domain/chef-papers";
import { getChefPaymentStatus, totalOf } from "@/lib/domain/chef-payments";
import { clientAddress, shiftAddress } from "@/lib/domain/chef-today";
import { onsiteContacts } from "@/lib/domain/onsite-contact";
import { missingAnswer, missingOfChef, moneyAnswer } from "@/lib/domain/portal-questions";
import { formatEuro, humanStatus } from "@/lib/hours-labels";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, formatDutchDateTime, formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";

/**
 * Offers that wait for this chef's answer and the shifts the chef said yes to, from today on and the one
 * of last night until it ends. Whom to ask for only comes after a yes; how to get in stands on the page.
 */
export async function chefMyShifts(chefId: string) {
  const now = new Date();
  const startOfToday = amsterdamMidnightUtc(amsterdamDayKey(now));

  const rows = await db
    .select({ p: placements, s: shifts, client: clients.companyName, at: clientAddress })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        eq(placements.chefId, chefId),
        inArray(placements.status, ["proposed", "accepted", "confirmed"]),
        or(gte(shifts.startsAt, startOfToday), gt(shifts.endsAt, now)),
      ),
    )
    .orderBy(shifts.startsAt, placements.id);

  const proposals = rows.filter((r) => r.p.status === "proposed");
  const confirmed = rows.filter((r) => r.p.status === "accepted" || r.p.status === "confirmed");
  const contacts = await onsiteContacts(confirmed.map((r) => r.p.id));
  const shape = (r: (typeof rows)[number]) => ({
    client: r.client,
    role: formatShiftRole(r.s.roleNeeded),
    when: formatDutchDateTime(r.s.startsAt),
    until: formatDutchTime(r.s.endsAt),
    where: shiftAddress(r.s, r.at),
    status: r.p.status === "proposed" ? "voorgesteld (wacht op jouw antwoord)" : r.p.status === "accepted" ? "geaccepteerd (nog te bevestigen door kantoor)" : "bevestigd",
  });
  const withContact = (r: (typeof rows)[number]) => {
    const contact = contacts.get(r.p.id);
    return {
      ...shape(r),
      contactOnSite: contact?.name || contact?.phone ? { name: contact.name, phone: contact.phone } : null,
      arrival: contact?.arrival ? "Waar je je meldt, staat op de pagina van deze dienst bij Mijn shifts." : null,
    };
  };
  const next = confirmed.find((r) => r.s.endsAt > now);
  return {
    proposals: proposals.map(shape),
    confirmed: confirmed.map(withContact),
    nextConfirmed: next ? withContact(next) : null,
  };
}

/** Hours buckets: to log, rejected (action needed), and the money picture. */
export async function chefMyHours(chefId: string) {
  const rows = await db
    .select({ h: shiftHours, s: shifts, client: clients.companyName })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(eq(shiftHours.chefId, chefId))
    .orderBy(desc(shifts.startsAt), shiftHours.id);
  const { buckets, toReceive } = await getChefPaymentStatus(chefId);

  const eur = ({ amountCents, unknown }: { amountCents: number; unknown: number }) =>
    unknown === 0
      ? formatEuro(amountCents)
      : `${amountCents === 0 ? "Nog niet bekend" : formatEuro(amountCents)} (van ${unknown} ${unknown === 1 ? "dienst" : "diensten"} ontbreekt het tarief)`;
  const toLog = rows.filter((r) => r.h.status === "draft");
  const rejected = rows.filter((r) => r.h.status === "client_rejected" || r.h.status === "admin_rejected");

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
    // The same sums as on the first page. What was passed on before is not in "te ontvangen".
    money: {
      teOntvangen: eur(toReceive),
      inControle: eur(totalOf(buckets, "awaiting_client", "awaiting_office")),
      afgekeurd: eur(totalOf(buckets, "rejected")),
      eerderDoorgezet: toReceive.earlier ? "Bekijk bij Geld wat eerder is doorgezet voor uitbetaling." : null,
      wanneer: (await moneyAnswer({ chefId, locale: "nl" })).lines.join(" "),
    },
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

/** Profile + onboarding status — "what's still missing so I can be planned + paid". The same list as the page. */
export async function chefMyProfile(chefId: string) {
  const found = await missingOfChef(chefId, "nl");
  if (!found) return null;
  const { chef: c, needed, profile } = found;
  return {
    name: c.fullName,
    vakniveau: formatShiftRole(c.vakniveau),
    city: c.city,
    onboarding:
      c.onboardingStatus === "submitted" ? "afgerond" : c.onboardingStatus === "in_progress" ? "nog niet af" : "nog niet gestart",
    /** What the chef has to send before working and being paid. */
    missing: needed.page?.labels ?? [],
    toAdd: profile.pages.flatMap((page) => page.labels),
    withOffice: [...needed.office, ...profile.waiting, ...profile.office],
    antwoord: (await missingAnswer({ chefId, locale: "nl" })).lines.join(" "),
  };
}

/* ----- wave PR-9 additions: own documents + own rating average ----- */

/** Own documents with expiry — the chef's self-serve "wanneer verloopt m'n certificaat?". */
export async function chefMyDocuments(chefId: string) {
  const rows = await db
    .select({
      type: chefDocuments.type,
      filename: chefDocuments.filename,
      expiresAt: chefDocuments.expiresAt,
      verifiedAt: chefDocuments.verifiedAt,
      createdAt: chefDocuments.createdAt,
    })
    .from(chefDocuments)
    .where(and(eq(chefDocuments.chefId, chefId), isNull(chefDocuments.deletedAt)))
    .orderBy(chefDocuments.createdAt, chefDocuments.id);
  const soon = addDaysToKey(amsterdamDayKey(new Date()), 60);
  const day = (at: Date) => formatDutchDay(at, { day: "numeric", month: "long", year: "numeric" });
  return rows.map((r) => ({
    type: DOCUMENT_LABELS[r.type],
    // The name of a scan of an ID can hold its number.
    filename: isIdentityPaper(r.type) ? null : r.filename,
    addedOn: day(r.createdAt),
    expiresAt: r.expiresAt ? day(r.expiresAt) : null,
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
