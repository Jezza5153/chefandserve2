/**
 * The placements a klant may see: everything except `draft`, a private concept.
 * Every klant screen that shows a shift reads its chefs here.
 */
import { and, desc, eq, inArray, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, placements, shiftHours } from "@/lib/db/schema";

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
        })
        .from(placements)
        .innerJoin(chefs, eq(chefs.id, placements.chefId))
        .leftJoin(shiftHours, eq(shiftHours.placementId, placements.id))
        .where(and(inArray(placements.shiftId, shiftIds), ne(placements.status, "draft")))
        .orderBy(desc(placements.createdAt))
    : [];
  const byShift = new Map<string, typeof rows>();
  for (const row of rows) byShift.set(row.shiftId, [...(byShift.get(row.shiftId) ?? []), row]);
  return byShift;
}
