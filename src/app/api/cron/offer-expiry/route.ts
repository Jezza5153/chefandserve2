/**
 * GET /api/cron/offer-expiry — CHEF-PR2 offer-lifecycle sweep.
 *
 * Finds proposals that lapsed un-responded (status='proposed' AND expires_at < now,
 * on a still-future shift) and alerts the OFFICE once per placement: "voorstel verlopen
 * — chef reageerde niet, opnieuw voorstellen of andere chef kiezen?". NOTIFY-ONLY: the
 * placement keeps status 'proposed' (no auto-reject/enum change) — the office stays the
 * actor and can re-propose or cancel. Per-placement throttle (6 days) so a lingering
 * expired offer doesn't re-nag daily, and no more bells once it lapsed MAX_DAYS ago.
 *
 * OFFER_EXPIRY_SWEEP_ENABLED=true runs it as a trial; bells go out with OFFER_EXPIRY_SWEEP_SEND=true
 * as well (`runReminders`). `?dryRun=1` shows the trial without any flag.
 * Auth: Bearer CRON_SECRET (503 without secret, 401 on mismatch).
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { and, asc, eq, gt, inArray, isNotNull, lt } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, notifications, placements, shifts } from "@/lib/db/schema";
import { runReminders } from "@/lib/domain/reminder-run";
import { formatDutchDay } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { formatShiftRole } from "@/lib/labels";
import { officeUserIds, tellOffice } from "@/lib/notifications";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const THROTTLE_DAYS = 6;
const MAX_DAYS = 14;
const MAX_PER_RUN = 20;
const TYPE = "offer_expired";

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Offers the office already heard about within the throttle window. An offer that was made anew since then is another one. */
async function recentlyNotified(entityIds: string[]): Promise<Set<string>> {
  if (entityIds.length === 0) return new Set();
  const since = new Date(Date.now() - THROTTLE_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ entityId: notifications.entityId })
    .from(notifications)
    .innerJoin(placements, eq(placements.id, notifications.entityId))
    .where(
      and(
        eq(notifications.type, TYPE),
        gt(notifications.createdAt, since),
        gt(notifications.createdAt, placements.proposedAt),
        inArray(notifications.entityId, entityIds),
      ),
    );
  return new Set(rows.map((r) => r.entityId).filter((x): x is string => Boolean(x)));
}

const firstName = (full: string): string => full.trim().split(/\s+/)[0] || full;

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });

  const answer = await runReminders({
    job: "OFFER_EXPIRY_SWEEP",
    req,
    max: MAX_PER_RUN,
    // Nobody wants to hear it: then nothing is due.
    find: async () => ((await officeUserIds("shift_alert")).length > 0 ? findExpired() : { due: [], tooOld: 0 }),
    describe: (e) => ({ id: e.placementId, chef: e.chef, klant: e.client, dienst: e.startsAt, melding: messageFor(e) }),
    send: async (e) => {
      const told = await tellOffice("shift_alert", {
        type: TYPE,
        ...messageFor(e),
        actionUrl: `/admin/business/shifts/${e.shiftId}`,
        entityType: "placements",
        entityId: e.placementId,
      });
      return told ? "sent" : "failed";
    },
  });
  return NextResponse.json(answer);
}

type ExpiredOffer = Awaited<ReturnType<typeof findExpired>>["due"][number];

function messageFor(e: ExpiredOffer) {
  const seen = e.seenAt ? "gezien maar niet gereageerd" : "nog niet geopend";
  return {
    title: `Voorstel verlopen — ${firstName(e.chef)} reageerde niet`,
    body: `${formatShiftRole(e.role)} bij ${e.client ?? "een klant"} (${formatDutchDay(e.startsAt)}) — ${seen}. Opnieuw voorstellen of een andere chef kiezen?`,
  };
}

/** Lapsed proposals on still-future shifts (past shifts are moot), the first shift first. */
async function findExpired() {
  const now = new Date();
  const expired = await db
    .select({
      placementId: placements.id,
      expiresAt: placements.expiresAt,
      chef: chefs.fullName,
      seenAt: placements.seenAt,
      shiftId: shifts.id,
      role: shifts.roleNeeded,
      startsAt: shifts.startsAt,
      client: clients.companyName,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        eq(placements.status, "proposed"),
        isNotNull(placements.expiresAt),
        lt(placements.expiresAt, now),
        gt(shifts.startsAt, now),
      ),
    )
    .orderBy(asc(shifts.startsAt));

  const limit = new Date(now.getTime() - MAX_DAYS * 24 * 3600_000);
  const recent = expired.filter((e) => e.expiresAt! >= limit);
  const skip = await recentlyNotified(recent.map((e) => e.placementId));
  return { due: recent.filter((e) => !skip.has(e.placementId)), tooOld: expired.length - recent.length };
}
