/**
 * GET /api/cron/deliver-push — sends waiting phone messages: web push and WhatsApp.
 *
 * createNotification() (the bell) already fired inline; notifyUser() put a `web_push` and/or
 * `whatsapp` row in the outbox. Called every 2 minutes by the worker supervisor. A channel
 * that is off ends its waiting messages with that reason, so switching it on later does not
 * send months-old news. Two calls at once are fine: a row is claimed by one of them.
 *
 * Auth: Bearer CRON_SECRET.
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { env } from "@/lib/env";
import { skipWaiting } from "@/lib/integrations/outbox";
import { drainPush, pushSetup } from "@/lib/integrations/push";
import { drainWhatsApp, whatsAppSetup } from "@/lib/integrations/whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const CHANNELS = [
  { provider: "web_push", setup: pushSetup, drain: drainPush },
  { provider: "whatsapp", setup: whatsAppSetup, drain: drainWhatsApp },
];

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

  const channels: Record<string, unknown> = {};
  const off: string[] = [];
  const broken: string[] = [];
  for (const { provider, setup, drain } of CHANNELS) {
    const now = setup();
    if (now.state === "on") {
      channels[provider] = await drain();
    } else {
      channels[provider] = { skipped: await skipWaiting(provider, `Niet verstuurd: ${now.reason}.`) };
      (now.state === "off" ? off : broken).push(now.reason);
    }
  }

  if (broken.length > 0) {
    return NextResponse.json({ ok: false, error: broken.join("; "), channels }, { status: 500 });
  }
  return NextResponse.json({
    ok: true,
    ...(off.length === CHANNELS.length ? { skipped: off.join("; ") } : {}),
    channels,
  });
}
