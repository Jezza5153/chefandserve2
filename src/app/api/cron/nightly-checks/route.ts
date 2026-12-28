/**
 * GET /api/cron/nightly-checks — looks for differences in money (`domain/nightly-checks.ts`) and rings
 * one bell about what is new: at the people who hear signals about clients and may see invoices. It
 * changes nothing about the money.
 *
 * What was told stands in `business_settings`, and is written down before the bell rings: two runs at
 * once tell it once. What is right again goes off it, so it is news when it comes back.
 *
 * NIGHTLY_CHECKS_ENABLED=true switches it on. `?dryRun=1` shows what it finds, also while it is off.
 * Auth: Bearer CRON_SECRET (503 without secret, 401 mismatch).
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";

import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { businessSettings } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { nightlyChecks, type MoneyFinding } from "@/lib/domain/nightly-checks";
import { env } from "@/lib/env";
import { createNotification } from "@/lib/integrations/notifications";
import { officeUserIds } from "@/lib/notifications";
import { mayOpen } from "@/lib/rbac/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TOLD = "nightly_checks";
/** So many stand in the message itself. */
const LINES = 5;

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(req.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Hours without an invoice are one piece of news per client, however many sheets are added. */
const newsKey = (f: MoneyFinding) => (f.key.startsWith("unbilled:") ? f.key : `${f.key}|${f.fingerprint}`);

/** Writes down what is found now, and gives what was told before. */
async function swapTold(now: string[]): Promise<string[]> {
  return withTx(async (tx) => {
    await tx.insert(businessSettings).values({ key: TOLD, value: {} }).onConflictDoNothing();
    const [row] = await tx.select().from(businessSettings).where(eq(businessSettings.key, TOLD)).for("update");
    await tx.update(businessSettings).set({ value: { told: now }, updatedAt: new Date() }).where(eq(businessSettings.key, TOLD));
    return (row!.value as { told?: string[] }).told ?? [];
  });
}

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const look = new URL(req.url).searchParams.get("dryRun") === "1";
  if (!look && env.NIGHTLY_CHECKS_ENABLED !== "true") return NextResponse.json({ ok: true, skipped: "disabled" });

  const found = await nightlyChecks(new Date());
  if (look) {
    return NextResponse.json({
      ok: true,
      skipped: "Proef: er is niemand iets verteld.",
      found: found.length,
      lines: found.map((f) => `${f.title} ${f.why}`),
    });
  }

  const people: { userId: string; rights: ReadonlySet<string> }[] = [];
  for (const userId of await officeUserIds("client_signal")) {
    const { effectivePerms: rights } = await resolveAiActor(userId);
    if (rights.has("invoices.read")) people.push({ userId, rights });
  }
  if (people.length === 0) {
    return NextResponse.json({
      ok: true,
      skipped: "Niemand die facturen mag zien, krijgt berichten over klanten. Kies zo iemand bij Meldingen.",
      found: found.length,
    });
  }

  const before = await swapTold(found.map(newsKey));
  const news = found.filter((f) => !before.includes(newsKey(f)));
  if (news.length === 0) return NextResponse.json({ ok: true, found: found.length, new: 0, told: 0 });

  const more = news.length - LINES;
  const lines = news.slice(0, LINES).map((f) => f.title);
  let told = 0;
  for (const { userId, rights } of people) {
    const { ok } = await createNotification({
      userId,
      type: "nightly_checks",
      title: `Nachtcontrole: ${news.length === 1 ? "1 ding" : `${news.length} dingen`} om na te kijken`,
      body: more > 0 ? `${lines.join(" ")} En nog ${more}.` : lines.join(" "),
      actionUrl: news.length === 1 && mayOpen(news[0]!.href, rights) ? news[0]!.href : "/admin/business/invoices",
    });
    if (ok) told++;
  }
  if (told === 0) {
    // Nobody heard it, so it is still news tomorrow.
    await swapTold(before);
    return NextResponse.json({ ok: false, error: "geen enkele melding geplaatst", found: found.length }, { status: 502 });
  }
  return NextResponse.json({ ok: true, found: found.length, new: news.length, told });
}
