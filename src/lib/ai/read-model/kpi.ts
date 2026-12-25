/**
 * KPI read-models for the owner assistant (AI audit Wave 1) — the "profitability cockpit"
 * questions the UI already answers but the AI couldn't. All read-only, cents→euro for the
 * brain, and every heavy query reuses an EXISTING tested domain function (no new business
 * logic) except the signoff-backlog aggregate (one grouped query, neon-http-safe).
 */
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, shiftHours } from "@/lib/db/schema";
import {
  detectSwing,
  getClientRevenueBreakdown,
  getPlatformTimeSeries,
  type TimeBucket,
} from "@/lib/domain/reporting";
import { getUnbilledByClient } from "@/lib/domain/invoicing";
import { getReactivationChefs, type SilentOptions } from "@/lib/domain/intel";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import { amsterdamDayKey } from "@/lib/dutch-time";

/** To the cent, as the screens show it. */
const eur = (cents: number) => cents / 100;

/** Goes along with every answer about revenue. */
export const moneyNote = `${DEFINITIONS.revenue} ${DEFINITIONS.rateMargin}`;

/** Clients whose rates cost more than they bring in — ranked most-loss-making first. */
export async function lossMakingClients(rangeDays = 30) {
  const rows = await getClientRevenueBreakdown(rangeDays, { limit: 200 });
  const losing = rows
    .filter((r) => r.marginCents < 0)
    .sort((a, b) => a.marginCents - b.marginCents || a.id.localeCompare(b.id))
    .map((r) => ({ clientId: r.id, name: r.name, revenueEur: eur(r.revenueCents), tariefmargeEur: eur(r.marginCents), detail: r.detail }));
  return { rangeDays, count: losing.length, clients: losing, uitleg: moneyNote };
}

/**
 * What is on no invoice yet, per client — "wat kan ik nog factureren": approved hours with their
 * surcharges, costs to pass on and corrections. The same figures as the invoices page.
 */
export async function unbilledByClient() {
  const rows = await getUnbilledByClient();
  return {
    count: rows.length,
    totalEur: eur(rows.reduce((a, r) => a + r.totalCents, 0)),
    clients: rows.map((r) => ({
      clientId: r.clientId,
      name: r.companyName,
      hours: r.hoursCount,
      ...(r.costsCount > 0 ? { kostenposten: r.costsCount } : {}),
      ...(r.correctionsCount > 0 ? { correcties: r.correctionsCount } : {}),
      amountEur: eur(r.totalCents),
      oldestShift: r.oldestShiftDate,
    })),
  };
}

/** The remark with a week or month on its first day: figures go up to yesterday. */
export const NO_FIGURES_YET = "begint vandaag, dus er zijn nog geen cijfers";

/** Platform revenue/rate margin/fill-rate trend over week or month buckets + anomaly swings. */
export async function platformKpiTrend(bucket: TimeBucket = "month") {
  const now = new Date();
  const today = amsterdamDayKey(now);
  const series = await getPlatformTimeSeries({ bucket, now });
  const revenueSwing = detectSwing(series.points, "revenueCents");
  const marginSwing = detectSwing(series.points, "marginCents");
  return {
    bucket,
    points: series.points.map((p) => ({
      label: p.label,
      revenueEur: eur(p.revenueCents),
      tariefmargeEur: eur(p.marginCents),
      fillRate: p.fillRate,
      opmerking: !p.partial ? undefined : p.key === today ? NO_FIGURES_YET : "loopt nog, telt tot en met gisteren",
    })),
    totals: { revenueEur: eur(series.totals.revenueCents), tariefmargeEur: eur(series.totals.marginCents), fillRate: series.totals.fillRate },
    revenueSwing,
    marginSwing,
    uitleg: `${moneyNote} ${DEFINITIONS.filled}`,
  };
}

/** Good chefs gone quiet: they finished shifts and have not worked for a while. */
export async function atRiskChefs(opts: Pick<SilentOptions, "limit" | "sort">) {
  const { rows, total } = await getReactivationChefs(opts);
  return {
    count: total,
    chefs: rows.map((r) => ({ chefId: r.chefId, name: r.fullName, daysSinceLastShift: r.daysSince, completedShifts: r.completedShifts })),
  };
}

/**
 * Clients with hours awaiting THEIR signature, ranked by count, with how long the oldest has
 * been waiting.
 */
export async function signoffBacklog() {
  const rows = await db
    .select({
      clientId: shiftHours.clientId,
      name: clients.companyName,
      pending: sql<number>`count(*)::int`,
      maxWaitDays: sql<number | null>`(now() AT TIME ZONE 'Europe/Amsterdam')::date - (min(${shiftHours.submittedAt}) AT TIME ZONE 'Europe/Amsterdam')::date`,
    })
    .from(shiftHours)
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(eq(shiftHours.status, "submitted"))
    .groupBy(shiftHours.clientId, clients.companyName);
  const backlog = rows
    .sort((a, b) => b.pending - a.pending || a.clientId.localeCompare(b.clientId))
    .map((r) => ({ clientId: r.clientId, name: r.name, pending: r.pending, oldestWaitingDays: r.maxWaitDays != null ? Number(r.maxWaitDays) : null }));
  return { count: backlog.length, totalPending: backlog.reduce((a, r) => a + r.pending, 0), clients: backlog };
}
