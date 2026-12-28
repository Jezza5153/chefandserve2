/**
 * The placements a klant may see: everything except `draft`, a private concept.
 * Every klant screen that shows a shift reads its chefs here, and so does the assistant.
 * Never add the rate of the chef or a note of the office.
 */
import { cache } from "react";
import { and, desc, eq, inArray, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, placements, shiftHours, shifts } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { rateText, TERMS } from "@/lib/terms";

/** Per shift, newest first, each placement with its own hours. The caller has checked that the shifts are the klant's. */
export async function clientPlacements(shiftIds: string[]) {
  const rows = shiftIds.length
    ? await db
        .select({
          id: placements.id,
          shiftId: placements.shiftId,
          chefId: placements.chefId,
          status: placements.status,
          hoursStatus: shiftHours.status,
          chefName: chefs.fullName,
          chefVakniveau: chefs.vakniveau,
          chefYears: chefs.yearsExperience,
          chefEmploymentType: chefs.employmentType,
          confirmedAt: placements.confirmedAt,
          agreedClientRateCents: placements.agreedClientRateCents,
          termsVersion: placements.termsVersion,
        })
        .from(placements)
        .innerJoin(chefs, eq(chefs.id, placements.chefId))
        .leftJoin(shiftHours, eq(shiftHours.placementId, placements.id))
        .where(and(inArray(placements.shiftId, shiftIds), ne(placements.status, "draft")))
        .orderBy(desc(placements.createdAt), placements.id)
    : [];
  const byShift = new Map<string, typeof rows>();
  for (const row of rows) byShift.set(row.shiftId, [...(byShift.get(row.shiftId) ?? []), row]);
  return byShift;
}

export type ClientPlacement = NonNullable<ReturnType<Awaited<ReturnType<typeof clientPlacements>>["get"]>>[number];

/** The chef comes, or came. Only then the row says what was agreed: it can be left from an earlier booking. */
export const isAgreed = (p: { status: string }) => p.status === "confirmed" || p.status === "completed";

/**
 * What was agreed with the klant about one chef, in words. Null while the klant may not read it, and
 * when nothing was written down, as for a shift from the old system.
 */
export function clientAgreement(
  p: Pick<ClientPlacement, "status" | "confirmedAt" | "agreedClientRateCents" | "termsVersion">,
) {
  if (env.CLIENT_TERMS_ENABLED !== "true" || !isAgreed(p)) return null;
  if (!p.agreedClientRateCents && !p.termsVersion) return null;
  return {
    rate: p.agreedClientRateCents ? rateText(p.agreedClientRateCents) : null,
    confirmedOn: p.confirmedAt && formatDutchDay(p.confirmedAt, { day: "numeric", month: "long", year: "numeric" }),
    termsVersion: p.termsVersion,
    /** Only for the current version: the page has no older text. */
    termsPath: p.termsVersion === TERMS.version ? TERMS.path : null,
  };
}

/** The client behind a login. Once per page view: the layout and the page both ask. */
export const clientIdOf = cache(async (userId: string): Promise<string | null> => {
  const [row] = await db.select({ id: clients.id }).from(clients).where(eq(clients.userId, userId)).limit(1);
  return row?.id ?? null;
});

/**
 * The hours that wait for the signature of this client, the oldest shift first. The menu, the
 * dashboard, `/client/hours` and the assistant all count these rows, once per page view.
 */
export const hoursToSign = cache(async (clientId: string) =>
  db
    .select({
      id: shiftHours.id,
      shiftId: shifts.id,
      shiftStart: shifts.startsAt,
      chefName: chefs.fullName,
      startedAt: shiftHours.startedAt,
      endedAt: shiftHours.endedAt,
      workedMinutes: shiftHours.workedMinutes,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(and(eq(shiftHours.clientId, clientId), eq(shiftHours.status, "submitted")))
    .orderBy(shifts.startsAt, chefs.fullName),
);
