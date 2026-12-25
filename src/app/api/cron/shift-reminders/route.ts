/**
 * GET /api/cron/shift-reminders — CHEF-PR4 shift-relative reminders.
 *
 * Reminds the chef before a CONFIRMED shift at three tiers: ~24h, ~2h, ~15min.
 * Each tier fires at most once per placement and start time (audit_log breadcrumb): a shift that
 * moves gets its reminders again for the new time. We only ever send
 * the MOST-URGENT due tier, so a late-confirmed shift gets the 2h/start reminder,
 * never a stale 24h one; a tier whose moment has passed is skipped. In-app always; push for the
 * 2h + start tiers.
 *
 * NOTIFY-ONLY, chef-only. SHIFT_REMINDERS_ENABLED=true runs it as a trial; reminders go out with
 * SHIFT_REMINDERS_SEND=true as well (`runReminders`). `?dryRun=1` shows the trial without any flag.
 * Auth: Bearer CRON_SECRET (503 without secret, 401 mismatch).
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { and, asc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, placements, shifts } from "@/lib/db/schema";
import { runReminders } from "@/lib/domain/reminder-run";
import { amsterdamDayKey, formatDutchTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { notifyUser } from "@/lib/integrations/notifications";
import { formatShiftRole } from "@/lib/labels";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const AUDIT_ACTION = "placement.shift_reminder";

// Tiers ordered earliest → latest (least → most urgent). `hours` = "fire once we're
// within this many hours of start", `until` = "but no later than this". `push` = also send a Web Push.
const TIERS = [
  { key: "24h", hours: 24, until: 18, push: false },
  { key: "2h", hours: 2, until: 1, push: true },
  { key: "start", hours: 0.25, until: 0, push: true },
] as const;

const MAX_PER_RUN = 100;

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });

  const answer = await runReminders({
    job: "SHIFT_REMINDERS",
    req,
    max: MAX_PER_RUN,
    find: findDue,
    describe: (r) => ({ id: r.placementId, chef: r.chefName, melding: messageFor(r) }),
    send: remind,
  });
  return NextResponse.json(answer);
}

type DueReminder = Awaited<ReturnType<typeof findDue>>["due"][number];

/** Confirmed shifts that enter a tier now and did not get that reminder yet, the first shift first. */
async function findDue() {
  const now = new Date();
  const rows = await db
    .select({
      placementId: placements.id,
      chefUserId: chefs.userId,
      chefName: chefs.fullName,
      startsAt: shifts.startsAt,
      role: shifts.roleNeeded,
      company: clients.companyName,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        eq(placements.status, "confirmed"),
        isNotNull(chefs.userId),
        gt(shifts.startsAt, now),
        lte(shifts.startsAt, new Date(now.getTime() + TIERS[0].hours * 3_600_000)),
      ),
    )
    .orderBy(asc(shifts.startsAt));

  const sent = new Set<string>();
  if (rows.length > 0) {
    const breadcrumbs = await db
      .select({
        placementId: auditLog.resourceId,
        tier: sql<string>`${auditLog.after}->>'tier'`,
        startsAt: sql<string | null>`${auditLog.after}->>'startsAt'`,
      })
      .from(auditLog)
      .where(and(eq(auditLog.action, AUDIT_ACTION), inArray(auditLog.resourceId, rows.map((r) => r.placementId))));
    // Without a start: written before the start was kept. That one counts for every time.
    for (const b of breadcrumbs) sent.add(`${b.placementId}:${b.tier}:${b.startsAt ?? "any"}`);
  }

  // The most urgent tier each shift is in.
  const open = rows
    .map((r) => {
      const hoursUntil = (r.startsAt.getTime() - now.getTime()) / 3_600_000;
      const tier = TIERS.findLast((t) => hoursUntil <= t.hours)!;
      return { ...r, now, tier, late: hoursUntil < tier.until };
    })
    .filter((r) =>
      [r.startsAt.toISOString(), "any"].every((start) => !sent.has(`${r.placementId}:${r.tier.key}:${start}`)),
    );
  const due = open.filter((r) => !r.late);
  return { due, tooOld: open.length - due.length };
}

function messageFor(r: DueReminder): { title: string; body: string } {
  const where = r.company ?? "een klant";
  const when = formatDutchTime(r.startsAt);
  if (r.tier.key === "24h") {
    return amsterdamDayKey(r.startsAt) === amsterdamDayKey(r.now)
      ? { title: `Vandaag: ${where}`, body: `${formatShiftRole(r.role)} om ${when}. Tot straks!` }
      : { title: `Morgen: ${where}`, body: `${formatShiftRole(r.role)} om ${when}. Tot morgen!` };
  }
  return r.tier.key === "2h"
    ? { title: `Over ~2 uur: ${where}`, body: `Je shift start om ${when}. Klaar om te gaan?` }
    : { title: `Bijna tijd — ${where}`, body: `Start om ${when}. Veel succes!` };
}

async function remind(r: DueReminder): Promise<"sent" | "already" | "failed"> {
  const start = r.startsAt.toISOString();
  // Written down first, and only if it is not there yet: two schedulers call this route.
  const claimed = await db.execute(sql`
    INSERT INTO audit_log (action, resource, resource_id, after)
    SELECT ${AUDIT_ACTION}, 'placements', ${r.placementId},
      jsonb_build_object('tier', ${r.tier.key}::text, 'startsAt', ${start}::text)
    WHERE NOT EXISTS (
      SELECT 1 FROM audit_log
      WHERE action = ${AUDIT_ACTION} AND resource_id = ${r.placementId} AND after->>'tier' = ${r.tier.key}
        AND coalesce(after->>'startsAt', ${start}) = ${start}
    )
    RETURNING id`);
  const [line] = claimed.rows;
  if (!line) return "already";

  const res = await notifyUser({
    userId: r.chefUserId!,
    type: `shift_reminder_${r.tier.key}`,
    ...messageFor(r),
    actionUrl: `/chef/shifts/${r.placementId}`,
    entityType: "placement",
    entityId: r.placementId,
    push: r.tier.push,
  });
  if (res.ok) return "sent";
  // Not told, so not written down: the next run tries again while the moment lasts.
  await db.delete(auditLog).where(eq(auditLog.id, String(line.id)));
  return "failed";
}
