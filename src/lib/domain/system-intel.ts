/**
 * System cockpit intelligence — Phase A (read-only). Pure + deterministic.
 *
 * Ranks the super-admin "Aandacht nodig" queue so the worst platform problem
 * surfaces first, and rolls the signals into one overall health label. No DB,
 * no React — testable. AI usage is a dashboard card, NEVER an urgent item.
 */

import type { IconName } from "@/components/admin/icons";
import type { HealthPart, PartState } from "@/lib/integrations/health-report";

export type SystemAttentionKind =
  | "critical_error" // 1 — unresolved critical/error in error_log
  | "failed_outbox" // 2 — integration_outbox failed
  | "privacy_overdue" // 3 — privacy_requests past dueDate
  | "backup_failed" // 4 — last backup failed / stale / never made
  | "health_failing" // 5 — a part of the system late or broken
  | "email_bounce_spike" // 6 — bounces over threshold (7d)
  | "webhook_failure" // 7 — webhooks_received.processing_error
  | "privacy_due_soon"; // 8 — privacy due within 7 days

export type SystemTone = "red" | "amber" | "blue" | "grey";

export type SystemAttentionItem = {
  kind: SystemAttentionKind;
  tone: SystemTone;
  icon: IconName;
  title: string;
  detail?: string;
  href: string;
  cta?: string;
};

/** Lower = more urgent (rendered first). */
const PRIORITY: Record<SystemAttentionKind, number> = {
  critical_error: 1,
  failed_outbox: 2,
  privacy_overdue: 3,
  backup_failed: 4,
  health_failing: 5,
  email_bounce_spike: 6,
  webhook_failure: 7,
  privacy_due_soon: 8,
};

/**
 * Deterministic priority sort. `Array.sort` is stable, so items of equal kind
 * keep insertion order. AI/usage never appears here — it is informational only.
 */
export function rankSystemItems(items: SystemAttentionItem[]): SystemAttentionItem[] {
  return [...items].sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]);
}

/* ----- parts of the system ------------------------------------------------- */

export const PART_STATE_NL: Record<PartState, string> = {
  ok: "Werkt",
  late: "Te laat",
  broken: "Stuk",
  never: "Nog nooit gewerkt",
  off: "Niet ingeschakeld",
};

/** The parts that need somebody. No backup counts too, also when nobody switched it on. */
export function healthItems(parts: HealthPart[]): SystemAttentionItem[] {
  return parts
    .filter((p) => p.alarm || p.state === "broken" || p.state === "late" || (p.key === "backup" && p.state !== "ok"))
    .map((p) => ({
      kind: p.key === "backup" ? "backup_failed" : "health_failing",
      tone: p.alarm ? "red" : "amber",
      icon: p.key === "backup" ? "clock" : "activity",
      title: `${p.label}: ${PART_STATE_NL[p.state].toLowerCase()}`,
      detail: p.detail,
      href: "/admin/system/health",
      cta: "Bekijk",
    }));
}

/* ----- overall health rollup ---------------------------------------------- */

export type SystemHealth = "operationeel" | "aandacht" | "kritiek";

export type HealthSignals = {
  criticalErrors: number; // unresolved critical errors
  healthDown: boolean; // a part of the system late or broken, long enough to raise the alarm
  backupFailedOrStale: boolean;
  /** a part that is not urgent but not fine either: a stumble, or no backup switched on */
  attention?: boolean;
  outboxFailed: number;
  webhookFailures: number;
  privacyOverdue: number;
};

/**
 * One label for the page header / footer dot.
 * kritiek = something is broken now (critical errors · core health down · backup gone).
 * aandacht = degraded but not down (failed outbox/webhooks · overdue privacy SLA).
 * operationeel = nothing flagged.
 */
export function systemHealthRollup(s: HealthSignals): SystemHealth {
  if (s.criticalErrors > 0 || s.healthDown || s.backupFailedOrStale) return "kritiek";
  if (s.attention || s.outboxFailed > 0 || s.webhookFailures > 0 || s.privacyOverdue > 0) return "aandacht";
  return "operationeel";
}
