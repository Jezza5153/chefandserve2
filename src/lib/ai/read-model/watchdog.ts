/**
 * Watchdog read-model — what the office should hear about without asking. Three deterministic
 * detectors (no LLM calls — predictable, cost-free):
 *
 *   1. staleOpenShifts — future shifts still 'open' >24h after posting → suggest tariff bump /
 *      widening the selection.
 *   2. silentChefs — active chefs with no placement AND no contact-log touch in 30+ days →
 *      draft a check-in.
 *   3. lowRatings — ratings ≤2★ in the last 7 days → draft an apology / follow-up call.
 *
 * Names + counts only (no rates, no PII beyond names — the notification needs a human handle).
 * Consumed by /api/cron/ai-watchdog which turns findings into throttled owner notifications.
 */
import { and, desc, eq, gt, inArray, isNull, lt, max, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import { chefs, clients, contactLogs, placements, ratings, shifts } from "@/lib/db/schema";
import { filledPlaces } from "@/lib/domain/report-definitions";
import { amsterdamDayKey, daysBetweenKeys } from "@/lib/dutch-time";

/** The most each detector gives, unless the caller asks for another number. */
const PER_DETECTOR_CAP = 10;

export type StaleOpenShift = {
  shiftId: string;
  clientId: string;
  client: string;
  role: string;
  startsAt: Date;
  openForHours: number;
  openSlots: number;
};

export type SilentChef = {
  chefId: string;
  chef: string;
  lastSeenDays: number | null; // null = never seen at all
};

export type LowRating = {
  ratingId: string;
  chefId: string | null;
  chef: string | null;
  /** Null for a rating by the office itself. */
  clientId: string | null;
  client: string | null;
  stars: number;
  createdAt: Date;
};

export type WatchdogFindings = {
  staleOpenShifts: StaleOpenShift[];
  silentChefs: SilentChef[];
  lowRatings: LowRating[];
};

/** Future shifts still 'open' >24h after posting that miss a chef, soonest first. */
export async function findStaleOpenShifts(now: Date, limit = PER_DETECTOR_CAP): Promise<StaleOpenShift[]> {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const s = alias(shifts, "s"); // the name report-definitions expects
  const rows = await db
    .select({
      id: s.id,
      clientId: s.clientId,
      client: clients.companyName,
      role: s.roleNeeded,
      startsAt: s.startsAt,
      createdAt: s.createdAt,
      openSlots: sql<number>`s.headcount - ${filledPlaces}`,
    })
    .from(s)
    .leftJoin(clients, eq(s.clientId, clients.id))
    .where(and(eq(s.status, "open"), gt(s.startsAt, now), lt(s.createdAt, cutoff), sql`${filledPlaces} < s.headcount`))
    .orderBy(s.startsAt)
    .limit(limit);

  return rows.map((r) => ({
    shiftId: r.id,
    clientId: r.clientId,
    client: r.client ?? "onbekende klant",
    role: String(r.role).replace(/_/g, " "),
    startsAt: r.startsAt,
    openForHours: Math.round((now.getTime() - r.createdAt.getTime()) / 3_600_000),
    openSlots: r.openSlots,
  }));
}

/** Active chefs with no placement and no contact-log touch in `silentDays` (default 30). */
export async function findSilentChefs(now: Date, silentDays = 30, limit = PER_DETECTOR_CAP): Promise<SilentChef[]> {
  const cutoff = new Date(now.getTime() - silentDays * 24 * 60 * 60 * 1000);
  const activeChefs = await db
    .select({ id: chefs.id, name: chefs.fullName, createdAt: chefs.createdAt })
    .from(chefs)
    .where(and(isNull(chefs.deletedAt), eq(chefs.status, "active")));
  if (activeChefs.length === 0) return [];
  const ids = activeChefs.map((c) => c.id);

  const [lastPlacement, lastContact] = await Promise.all([
    db
      .select({ chefId: placements.chefId, last: max(placements.createdAt) })
      .from(placements)
      .where(inArray(placements.chefId, ids))
      .groupBy(placements.chefId),
    db
      .select({ targetId: contactLogs.targetId, last: max(contactLogs.createdAt) })
      .from(contactLogs)
      .where(and(eq(contactLogs.targetType, "chef"), inArray(contactLogs.targetId, ids)))
      .groupBy(contactLogs.targetId),
  ]);
  const lastSeen = new Map<string, Date>();
  const bump = (id: string, d: Date | null) => {
    if (!d) return;
    const cur = lastSeen.get(id);
    if (!cur || d > cur) lastSeen.set(id, d);
  };
  for (const p of lastPlacement) bump(p.chefId, p.last);
  for (const c of lastContact) bump(c.targetId, c.last);

  return activeChefs
    .filter((c) => c.createdAt < cutoff) // a chef newer than the window isn't "silent"
    .map((c) => {
      const seen = lastSeen.get(c.id) ?? null;
      return {
        chefId: c.id,
        chef: c.name,
        lastSeenDays: seen ? daysBetweenKeys(amsterdamDayKey(seen), amsterdamDayKey(now)) : null,
        _silent: !seen || seen < cutoff,
      };
    })
    .filter((c) => c._silent)
    .map(({ chefId, chef, lastSeenDays }) => ({ chefId, chef, lastSeenDays }))
    .sort((a, b) => (b.lastSeenDays ?? 9999) - (a.lastSeenDays ?? 9999))
    .slice(0, limit);
}

/** Ratings ≤2★ from the last `days` (default 7), newest first. */
export async function findLowRatings(now: Date, days = 7, limit = PER_DETECTOR_CAP): Promise<LowRating[]> {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({
      id: ratings.id,
      chefId: ratings.chefId,
      chef: chefs.fullName,
      clientId: ratings.clientId,
      client: clients.companyName,
      stars: ratings.stars,
      createdAt: ratings.createdAt,
    })
    .from(ratings)
    .leftJoin(chefs, eq(ratings.chefId, chefs.id))
    .leftJoin(clients, eq(ratings.clientId, clients.id))
    .where(and(gt(ratings.createdAt, since), lt(ratings.stars, 3)))
    .orderBy(desc(ratings.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    ratingId: r.id,
    chefId: r.chefId,
    chef: r.chef,
    clientId: r.clientId,
    client: r.client,
    stars: r.stars,
    createdAt: r.createdAt,
  }));
}

export async function runWatchdog(now: Date, limit = PER_DETECTOR_CAP): Promise<WatchdogFindings> {
  const [staleOpenShifts, silentChefs, lowRatings] = await Promise.all([
    findStaleOpenShifts(now, limit),
    findSilentChefs(now, 30, limit),
    findLowRatings(now, 7, limit),
  ]);
  return { staleOpenShifts, silentChefs, lowRatings };
}
