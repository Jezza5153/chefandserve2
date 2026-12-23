/**
 * GET /api/cron/daily-briefing — makes the "dagstart" (read-model/briefing.ts) for everybody who gets it,
 * each with what that person may see, and delivers it: in-app notification + e-mail, plus a gated WhatsApp
 * hook (lights up once a Meta-approved template lands). Who gets it stands in the setting; nobody chosen is
 * the first owner.
 *
 * WHY app-side and not a Railway worker: the briefing reuses the shared read-model (shifts /
 * shift_hours / placement_comments / documents) behind the `@/` alias, which the standalone
 * `workers/` deploy can't import. The worker supervisor calls
 * THIS endpoint every hour. It sends from the owner's chosen hour on (Europe/Amsterdam).
 *
 * One a day: a run first takes the day (`lastSentDate`), and only the run that has it sends, the way
 * the setting stands at that moment. When nothing arrived it gives the day back, and the next hour tries
 * again. It writes nothing else of the setting, so what the owner chooses while this runs stays.
 *
 * Auth: Vercel-Cron-style `Authorization: Bearer <CRON_SECRET>`. No secret → 503. The send is
 * gated on the owner's opt-in (business_settings 'daily_briefing'.enabled, default OFF).
 */
import { timingSafeEqual } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { env } from "@/lib/env";
import {
  getDailyBriefingConfig,
  invalidateSettingCache,
  readDailyBriefing,
  SETTING_KEYS,
  type DailyBriefingConfig,
} from "@/lib/business-settings";
import { buildDailyBriefing, type DailyBriefing } from "@/lib/ai/read-model/briefing";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";
import { amsterdamDayKey, formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { createNotification } from "@/lib/integrations/notifications";
import { sendEmail } from "@/lib/email";
import { recordEmailMessage } from "@/lib/integrations";
import { morningReaders } from "@/lib/notifications";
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

const { key, value } = businessSettings;
const sentOn = sql`${value}->>'lastSentDate'`;

/** Takes this day for one run, with the setting as it stands now. Null: another run has it, or it was just switched off. */
async function take(day: string): Promise<DailyBriefingConfig | null> {
  const [row] = await db
    .update(businessSettings)
    .set({ value: sql`jsonb_set(${value}, '{lastSentDate}', to_jsonb(${day}::text))` })
    .where(and(eq(key, SETTING_KEYS.dailyBriefing), sql`${value}->>'enabled' = 'true'`, sql`${sentOn} is distinct from ${day}`))
    .returning({ value });
  return row ? readDailyBriefing(row.value as Record<string, unknown>) : null;
}

/** Nothing went out: the next hour may try again. */
async function giveBack(day: string): Promise<void> {
  await db
    .update(businessSettings)
    .set({ value: sql`${value} - 'lastSentDate'` })
    .where(and(eq(key, SETTING_KEYS.dailyBriefing), sql`${sentOn} = ${day}`));
}

/** One person's morning, with the page they start on. */
type Morning = { briefing: DailyBriefing; page: string };
async function morningOf(userId: string, now: Date): Promise<Morning> {
  const rights = (await resolveAiActor(userId)).effectivePerms;
  const page = rights.has("cockpit.read") ? "/admin/business" : "/admin/planning";
  return { briefing: await buildDailyBriefing(now, { userId, rights }), page };
}

/** Per channel true, or why it did not arrive. A channel that is off is not in it. */
async function deliver(to: { id: string; email: string }, { briefing, page }: Morning, channels: DailyBriefingConfig["channels"], subject: string) {
  const sent: { app?: boolean; email?: true | string } = {};
  if (channels.app) {
    const bell = { userId: to.id, type: "daily_briefing", title: "Je dagstart staat klaar", body: briefing.text, actionUrl: page };
    sent.app = (await createNotification(bell)).ok;
  }
  if (channels.email) {
    const body = `${briefing.text}\n\nAlles bij elkaar: ${env.NEXT_PUBLIC_APP_URL}${page}`;
    const r = await sendEmail({ to: to.email, subject, react: OwnerMessageEmail({ title: subject, body }) });
    if (r.ok && r.id) {
      const mail = { providerMessageId: r.id, toEmail: to.email, template: "OwnerMessageEmail", eventKey: "daily_briefing" };
      await recordEmailMessage(mail).catch(() => {});
    }
    sent.email = r.ok ? true : (r.error ?? "niet verstuurd");
  }
  return sent;
}

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // The owner may have saved another choice on another server a moment ago.
  invalidateSettingCache(SETTING_KEYS.dailyBriefing);
  const before = await getDailyBriefingConfig();
  if (!before.enabled) {
    return NextResponse.json({ ok: true, skipped: "disabled" }, { status: 200 });
  }

  const now = new Date();
  const hour = Number(formatDutchTime(now).slice(0, 2));
  const waits = (until: number) => NextResponse.json({ ok: true, waitsUntilHour: until }, { status: 200 });
  if (hour < before.hour) return waits(before.hour);

  try {
    // Idempotent: at most one send per Amsterdam day.
    const date = amsterdamDayKey(now);
    if (before.lastSentDate === date) {
      return NextResponse.json({ ok: true, skipped: "already_sent", date }, { status: 200 });
    }

    const readers = await morningReaders(before.to);
    if (readers.length === 0) {
      return NextResponse.json({ ok: false, error: "no owner user to brief" }, { status: 500 });
    }
    // Made before the day is taken: when this fails the day is still free.
    const mornings = new Map<string, Morning>();
    for (const { id } of readers) mornings.set(id, await morningOf(id, now));

    const cfg = await take(date);
    if (!cfg) {
      return NextResponse.json({ ok: true, skipped: "taken_or_switched_off", date }, { status: 200 });
    }
    // Moved to a later hour while the text was being made.
    if (hour < cfg.hour) {
      await giveBack(date);
      return waits(cfg.hour);
    }

    const subject = `Je dagstart — ${formatDutchDay(now, { weekday: "long", day: "numeric", month: "long" })}`;
    const sent: Awaited<ReturnType<typeof deliver>>[] = [];
    // Who gets it can have changed too.
    for (const person of await morningReaders(cfg.to)) {
      sent.push(await deliver(person, mornings.get(person.id) ?? (await morningOf(person.id, now)), cfg.channels, subject));
    }
    // Hook is ready; actual send is gated on a Meta-approved template (sent.dm).
    const whatsapp = cfg.channels.whatsapp && { whatsapp: cfg.whatsappTo ? "gated:awaiting_template_approval" : "skipped:no_recipient" };

    const results = sent.flatMap((one) => Object.values(one));
    const refused = results.some((r) => r !== true);
    const arrived = results.includes(true);
    // Also when no channel is on that works: whoever switches one on today still gets it today.
    if (!arrived) await giveBack(date);
    if (refused && !arrived) {
      return NextResponse.json({ ok: false, error: "dagstart niet verstuurd", sent }, { status: 502 });
    }

    return NextResponse.json(
      refused
        ? { ok: false, error: "dagstart niet helemaal verstuurd", sent, ...whatsapp }
        : { ok: true, date, sent, ...whatsapp },
      { status: refused ? 502 : 200 },
    );
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "briefing failed" },
      { status: 500 },
    );
  }
}
