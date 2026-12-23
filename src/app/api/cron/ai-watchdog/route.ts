/**
 * GET /api/cron/ai-watchdog — what the office should hear about without asking.
 *
 * Runs the three deterministic detectors (read-model/watchdog.ts) and turns each finding into an
 * office notification with the next step and a link:
 *   - stale open shift  → "overweeg tarief verhogen / selectie verbreden" + the shift
 *   - silent chef       → call, or let the assistant prepare a message + the chef
 *   - low rating (≤2★)  → read the feedback and call the client + the chef
 *
 * Nothing goes to a chef or client, and no draft text stands in it. Per-entity
 * throttle (6 days) so the same finding doesn't re-nag daily. Called by the job in
 * workers/supervisor.ts. Dark-launched: no-op unless AI_WATCHDOG_ENABLED=true.
 * Auth: Bearer CRON_SECRET (503 without secret, 401 on mismatch).
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { and, eq, gt, inArray } from "drizzle-orm";

import { watchdogEnabled } from "@/lib/ai/config";
import { runWatchdog } from "@/lib/ai/read-model/watchdog";
import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { tellOffice } from "@/lib/notifications";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const THROTTLE_DAYS = 6;
const TYPES = {
  staleShift: "watchdog_stale_shift",
  silentChef: "watchdog_silent_chef",
  lowRating: "watchdog_low_rating",
} as const;

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** entityIds the office already heard about for `type` within the throttle window. */
async function recentlyNotified(type: string, entityIds: string[]): Promise<Set<string>> {
  if (entityIds.length === 0) return new Set();
  const since = new Date(Date.now() - THROTTLE_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ entityId: notifications.entityId })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, type),
        gt(notifications.createdAt, since),
        inArray(notifications.entityId, entityIds),
      ),
    );
  return new Set(rows.map((r) => r.entityId).filter((x): x is string => Boolean(x)));
}

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  if (!watchdogEnabled()) {
    return NextResponse.json({ ok: true, skipped: "disabled" }, { status: 200 });
  }

  const now = new Date();
  const findings = await runWatchdog(now);
  const notified = { staleShifts: 0, silentChefs: 0, lowRatings: 0 };

  // 1) Stale open shifts → tariff/selection suggestion
  {
    const skip = await recentlyNotified(TYPES.staleShift, findings.staleOpenShifts.map((s) => s.shiftId));
    for (const s of findings.staleOpenShifts) {
      if (skip.has(s.shiftId)) continue;
      const told = await tellOffice("shift_alert", {
        type: TYPES.staleShift,
        title: `Dienst staat al ${s.openForHours} uur open`,
        body: `${s.role} bij ${s.client} (${formatDutchDay(s.startsAt)}) heeft nog ${s.openSlots} open plek(ken). Overweeg het tarief te verhogen of de selectie te verbreden — of vraag de assistent: "stel chefs voor voor deze dienst".`,
        actionUrl: `/admin/business/shifts/${s.shiftId}`,
        entityType: "shifts",
        entityId: s.shiftId,
      });
      if (told) notified.staleShifts++;
    }
  }

  // 2) Silent chefs → check-in draft
  {
    const skip = await recentlyNotified(TYPES.silentChef, findings.silentChefs.map((c) => c.chefId));
    for (const c of findings.silentChefs) {
      if (skip.has(c.chefId)) continue;
      const ago = c.lastSeenDays == null ? "nog nooit" : `${c.lastSeenDays} dagen geleden`;
      const told = await tellOffice("shift_alert", {
        type: TYPES.silentChef,
        title: `Al even geen contact met ${c.chef}`,
        body: `Laatste activiteit: ${ago}. Bel even, of vraag de assistent om een berichtje klaar te zetten.`,
        actionUrl: `/admin/business/chefs/${c.chefId}`,
        entityType: "chefs",
        entityId: c.chefId,
      });
      if (told) notified.silentChefs++;
    }
  }

  // 3) Low ratings → apology/follow-up draft
  {
    const skip = await recentlyNotified(TYPES.lowRating, findings.lowRatings.map((r) => r.ratingId));
    for (const r of findings.lowRatings) {
      if (skip.has(r.ratingId)) continue;
      const told = await tellOffice("client_signal", {
        type: TYPES.lowRating,
        title: `Lage beoordeling (${r.stars}★)${r.client ? ` van ${r.client}` : ""}`,
        body: `${r.chef ?? "Een chef"} kreeg ${r.stars}★. Bekijk de feedback en bel de klant even na.`,
        actionUrl: r.chefId ? `/admin/business/chefs/${r.chefId}` : "/admin/business",
        entityType: "ratings",
        entityId: r.ratingId,
      });
      if (told) notified.lowRatings++;
    }
  }

  return NextResponse.json(
    {
      ok: true,
      found: {
        staleShifts: findings.staleOpenShifts.length,
        silentChefs: findings.silentChefs.length,
        lowRatings: findings.lowRatings.length,
      },
      notified,
    },
    { status: 200 },
  );
}
