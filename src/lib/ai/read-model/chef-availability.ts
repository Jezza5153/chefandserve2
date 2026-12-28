/**
 * Per-chef availability read-model — "wanneer is chef X beschikbaar / is hij zaterdag vrij?".
 * The owner side of what the chef portal's mijn.beschikbaarheid shows: blocked days (available=
 * false, with who set them and the reason) + explicitly-free days for the coming period.
 * Read-only; owner-gated.
 */
import { and, asc, eq, gte, lte } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefAvailability, chefs } from "@/lib/db/schema";
import { SET_BY } from "@/lib/domain/chef-availability";
import { addDaysToKey, amsterdamDayKey, formatDutchDay } from "@/lib/dutch-time";

export async function chefAvailabilityForAi(args: { chefId: string; days: number }) {
  const [chef] = await db.select({ name: chefs.fullName }).from(chefs).where(eq(chefs.id, args.chefId)).limit(1);
  if (!chef) return null;

  // The date column holds 00:00 UTC of the Dutch day.
  const today = amsterdamDayKey(new Date());
  const from = new Date(today);
  const until = new Date(addDaysToKey(today, args.days));

  const rows = await db
    .select({
      date: chefAvailability.date,
      available: chefAvailability.available,
      source: chefAvailability.source,
      notes: chefAvailability.notes,
    })
    .from(chefAvailability)
    .where(and(eq(chefAvailability.chefId, args.chefId), gte(chefAvailability.date, from), lte(chefAvailability.date, until)))
    .orderBy(asc(chefAvailability.date));

  return {
    chef: chef.name,
    dagen: args.days,
    geblokkeerd: rows.filter((r) => !r.available).map((r) => ({
      datum: formatDutchDay(r.date),
      gezet: SET_BY[r.source],
      reden: r.notes ?? null,
    })),
    expliciet_vrij: rows.filter((r) => r.available).map((r) => formatDutchDay(r.date)),
    doorgegeven: rows.length,
  };
}
