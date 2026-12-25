/**
 * Business-KPI report data — the numbers behind the PDF "management dashboard": the live
 * business snapshot plus six months from the same series as the reporting screen.
 */
import { getKpiBaselines, type KpiBaselines } from "@/lib/domain/kpi-baselines";
import { getPlatformTimeSeries } from "@/lib/domain/reporting";
import { formatDutchDay } from "@/lib/dutch-time";
import { getBusinessSnapshot, type BusinessSnapshot } from "@/lib/ai/read-model/business";

/** `partial`: the month still runs and counts up to and including yesterday. */
export type KpiMonth = { key: string; label: string; revenueCents: number; marginCents: number; partial: boolean };

export type KpiReportData = {
  generatedAtLabel: string;
  snapshot: BusinessSnapshot;
  months: KpiMonth[];
  /** Forward steering numbers — same definitions as /admin/business/insights (docs/METRICS.md). */
  baselines: KpiBaselines;
};

export async function buildKpiReportData(now: Date): Promise<KpiReportData> {
  const [snapshot, baselines, series] = await Promise.all([
    getBusinessSnapshot(now),
    getKpiBaselines({ now }),
    getPlatformTimeSeries({ bucket: "month", now }),
  ]);
  return {
    generatedAtLabel: formatDutchDay(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
    snapshot,
    months: series.points.slice(-6).map((p) => ({
      key: p.key,
      label: `${formatDutchDay(p.key, { month: "short", year: "2-digit" })}${p.partial ? " (loopt nog)" : ""}`,
      revenueCents: p.revenueCents,
      marginCents: p.marginCents,
      partial: p.partial,
    })),
    baselines,
  };
}
