/**
 * GET /api/cron/health-check — looks at every part of the system and raises the alarm
 * (`src/lib/integrations/health-alerts.ts`). Safe to call from several places at once.
 *
 * Off unless HEALTH_ALERTS_ENABLED=true. Auth: Bearer CRON_SECRET.
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { env } from "@/lib/env";
import { sendHealthAlerts } from "@/lib/integrations/health-alerts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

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

  const result = await sendHealthAlerts();
  if ("mailed" in result && result.mailed === false) {
    return NextResponse.json({ ok: false, error: "de waarschuwing kon niet worden gemaild", ...result }, { status: 502 });
  }
  return NextResponse.json({ ok: true, ...result });
}
