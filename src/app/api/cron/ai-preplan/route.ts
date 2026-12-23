/**
 * GET /api/cron/ai-preplan — the nightly pre-plan (wave W3, the real "AI at scale" lever):
 * while everyone sleeps, autofillWeek() drafts every open slot of the coming 7 days as
 * CONCEPTS (invisible to chef + klant); the planner arrives to "AI heeft N van M plekken
 * vooringevuld — review & publiceer". Humans approve, the engine does the first pass.
 *
 * Idempotent by design: covered slots (incl. existing concepts) are skipped, so re-fires are
 * harmless. Dark-launched: no-op unless AI_PREPLAN_ENABLED=true. Auth: Bearer CRON_SECRET.
 * Called by workers/supervisor.ts (daily 05:30 Amsterdam).
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { preplanEnabled } from "@/lib/ai/config";
import { autofillWeek } from "@/lib/domain/roster-autofill";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { createNotification } from "@/lib/integrations/notifications";
import { firstOwner } from "@/lib/notifications";
import { passedOverText } from "@/lib/publish-skip-label";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  if (!preplanEnabled()) {
    return NextResponse.json({ ok: true, skipped: "disabled" }, { status: 200 });
  }
  const owner = await firstOwner();
  if (!owner) return NextResponse.json({ ok: true, skipped: "owner not found" }, { status: 200 });

  const start = new Date();
  const res = await autofillWeek({
    startUtc: start,
    endUtc: amsterdamMidnightUtc(addDaysToKey(amsterdamDayKey(start), 7)),
    actorUserId: owner.id,
  });

  // Tell the team only when there was something to plan.
  let notified = false;
  if (res.openSlotsBefore > 0) {
    const n = await createNotification({
      userId: owner.id,
      type: "ai_preplan",
      title:
        res.filled > 0
          ? `Nachtplan: ${res.filled} van ${res.openSlotsBefore} plekken vooringevuld`
          : `Nachtplan: geen kandidaten voor ${res.openSlotsBefore} open plek(ken)`,
      body:
        (res.filled > 0
          ? `De matching-engine heeft ${res.shiftsTouched} dienst(en) als concept voorgevuld — onzichtbaar voor chef & klant tot je publiceert. Review & publiceer in het planbord.`
          : "Overweeg het tarief te verhogen, de selectie te verbreden of nieuwe chefs te werven (zie demand.forecast).") +
        passedOverText(res.passedOver),
      actionUrl: "/admin/business/roster/planbord",
    });
    notified = n.ok;
  }

  const { filled, openSlotsBefore, shiftsTouched, passedOver } = res;
  // Counts only: this answer ends up in the log of the worker.
  return NextResponse.json({ ok: true, filled, openSlotsBefore, shiftsTouched, passedOver, notified }, { status: 200 });
}
