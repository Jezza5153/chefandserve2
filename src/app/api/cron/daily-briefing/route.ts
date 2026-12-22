/**
 * GET /api/cron/daily-briefing — assembles the owner's "dagstart" (yesterday recap + today
 * forecast, see read-model/briefing.ts) and delivers it: in-app notification + e-mail to
 * the first owner, plus a gated WhatsApp hook (lights up once a Meta-approved template lands).
 *
 * WHY app-side and not a Railway worker: the briefing reuses the shared read-model (shifts /
 * shift_hours / placement_comments / documents) behind the `@/` alias, which the standalone
 * `workers/` deploy can't import (same reason rag-ingest lives here). The worker supervisor calls
 * THIS endpoint every hour. It sends from the owner's chosen hour on (Europe/Amsterdam). When
 * nothing arrived it tries again an hour later; `lastSentDate` keeps it at one a day.
 *
 * Auth: Vercel-Cron-style `Authorization: Bearer <CRON_SECRET>`. No secret → 503. The send is
 * gated on the owner's opt-in (business_settings 'daily_briefing'.enabled, default OFF).
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { env } from "@/lib/env";
import { getDailyBriefingConfig, setSettingValue, SETTING_KEYS } from "@/lib/business-settings";
import { buildDailyBriefing } from "@/lib/ai/read-model/briefing";
import { createNotification } from "@/lib/integrations/notifications";
import { sendEmail } from "@/lib/email";
import { recordEmailMessage } from "@/lib/integrations";
import { firstOwner } from "@/lib/notifications";
import { OwnerMessageEmail } from "@/emails/OwnerMessageEmail";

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
  if (!authorized(req)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const cfg = await getDailyBriefingConfig();
  if (!cfg.enabled) {
    return NextResponse.json({ ok: true, skipped: "disabled" }, { status: 200 });
  }

  const now = new Date();
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Amsterdam" }).format(now),
  );
  if (hour < cfg.hour) return NextResponse.json({ ok: true, waitsUntilHour: cfg.hour }, { status: 200 });

  try {
    const briefing = await buildDailyBriefing(now);

    // Idempotent: at most one send per Amsterdam day.
    if (cfg.lastSentDate === briefing.date) {
      return NextResponse.json({ ok: true, skipped: "already_sent", date: briefing.date }, { status: 200 });
    }

    const owner = await firstOwner();
    if (!owner) {
      return NextResponse.json({ ok: false, error: "no owner user to brief" }, { status: 500 });
    }

    const subject = `Je dagstart — ${now.toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "long" })}`;
    const sent: Record<string, unknown> = {};

    if (cfg.channels.app) {
      const r = await createNotification({
        userId: owner.id,
        type: "daily_briefing",
        title: "Je dagstart staat klaar",
        body: briefing.text,
        actionUrl: "/admin/business",
      });
      sent.app = r.ok;
    }
    if (cfg.channels.email) {
      const r = await sendEmail({
        to: owner.email,
        subject,
        react: OwnerMessageEmail({ title: subject, body: briefing.text }),
      });
      // CLAUDE.md hard rule: every sendEmail pairs with recordEmailMessage. This one
      // predates the rule's enforcement here — and since the briefing now carries
      // people-data (birthdays, stale contacts), an untracked send is no longer ok.
      if (r.ok && r.id) {
        await recordEmailMessage({
          providerMessageId: r.id,
          toEmail: owner.email,
          template: "OwnerMessageEmail",
          eventKey: "daily_briefing",
        }).catch(() => {});
      }
      sent.email = r.ok ? true : r.error;
    }
    if (cfg.channels.whatsapp) {
      // Hook is ready; actual send is gated on a Meta-approved template (sent.dm).
      sent.whatsapp = cfg.whatsappTo ? "gated:awaiting_template_approval" : "skipped:no_recipient";
    }

    const results = [sent.app, sent.email].filter((r) => r !== undefined);
    const refused = results.some((r) => r !== true);
    if (refused && !results.includes(true)) {
      return NextResponse.json({ ok: false, error: "dagstart niet verstuurd", sent }, { status: 502 });
    }

    // Record the dedup marker (preserves the rest of the config).
    await setSettingValue(
      SETTING_KEYS.dailyBriefing,
      {
        enabled: cfg.enabled,
        hour: cfg.hour,
        channels: cfg.channels,
        whatsappTo: cfg.whatsappTo,
        lastSentDate: briefing.date,
      },
      owner.id,
    );

    return NextResponse.json(
      refused
        ? { ok: false, error: "dagstart niet helemaal verstuurd", sent }
        : { ok: true, date: briefing.date, hasUrgent: briefing.hasUrgent, sent },
      { status: refused ? 502 : 200 },
    );
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "briefing failed" },
      { status: 500 },
    );
  }
}
