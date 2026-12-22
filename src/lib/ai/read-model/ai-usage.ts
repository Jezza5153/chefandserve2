/**
 * AI token-usage tally: what the assistant uses and what that costs. Stored in
 * business_settings (jsonb), mirroring the owner-memory / owner-reminders pattern, no
 * migration. Bucketed per day, per model, so the blob stays bounded (pruned after 120 days).
 *
 * Every call to a model is counted by itself, at the price of the model that answered
 * (lib/ai/prices.ts). Older days hold tokens without an amount; those are priced when read.
 */
import { and, eq, gt, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, businessSettings } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { dailyBudgetUsd } from "@/lib/ai/config";
import { alertOffice } from "@/lib/ai/office-alert";
import { callCostUsd } from "@/lib/ai/prices";

const KEY = "ai_usage";
const PRUNE_AFTER_DAYS = 120;

type ModelTally = {
  /** Every token of the prompts, also those read from or written to the cache. */
  prompt: number;
  completion: number;
  /** Questions of a person; one question takes several calls. */
  turns: number;
  calls?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  /** What the calls cost in dollars, added up per call. */
  usd?: number;
};
/** days["2026-06-08"]["gpt-5.4"] = { prompt, completion, turns } */
export type UsageBag = { days: Record<string, Record<string, ModelTally>> };

function readBag(value: unknown): UsageBag {
  const days = (value as { days?: unknown } | null)?.days;
  if (days && typeof days === "object" && !Array.isArray(days)) {
    return { days: days as UsageBag["days"] };
  }
  return { days: {} };
}

/** yyyy-mm-dd in UTC — matches the date-only storage used elsewhere in the app. */
export function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** What a day of one model cost. Without an amount: every token at the price without cache. */
function tallyCostUsd(model: string, t: ModelTally): number {
  const tokens = { input: t.prompt, output: t.completion, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
  return t.usd ?? callCostUsd(model, tokens).usd;
}

/** PURE: sum every day bucket whose key is >= fromKey (lexicographic on yyyy-mm-dd). */
export function aggregateUsage(
  bag: UsageBag,
  fromKey: string,
): { prompt: number; completion: number; turns: number; usd: number; models: Set<string> } {
  let prompt = 0;
  let completion = 0;
  let turns = 0;
  let usd = 0;
  const models = new Set<string>();
  for (const [k, day] of Object.entries(bag.days)) {
    if (k < fromKey) continue;
    for (const [model, t] of Object.entries(day)) {
      prompt += t.prompt;
      completion += t.completion;
      turns += t.turns;
      usd += tallyCostUsd(model, t);
      models.add(model);
    }
  }
  return { prompt, completion, turns, usd, models };
}

/** PURE: cost from per-1M-token prices, or null when prices aren't configured. */
export function computeCost(
  prompt: number,
  completion: number,
  pricing: { inputPer1M: number; outputPer1M: number } | null,
): number | null {
  if (!pricing) return null;
  return (prompt / 1_000_000) * pricing.inputPer1M + (completion / 1_000_000) * pricing.outputPer1M;
}

/**
 * Add one call to the tally. Best-effort: callers catch, so a tally failure never breaks the
 * chat response. No-op on empty usage.
 */
export async function recordAiUsage(args: {
  /** The model that answered. */
  model: string;
  /** The whole prompt, including what was read from or written to the cache. */
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  /** False for the second and later calls of one question. */
  newTurn?: boolean;
  now: Date;
}): Promise<void> {
  if (args.promptTokens <= 0 && args.completionTokens <= 0) return;
  const cacheRead = args.cacheReadTokens ?? 0;
  const cacheWrite5m = args.cacheWrite5mTokens ?? 0;
  const cacheWrite1h = args.cacheWrite1hTokens ?? 0;
  const input = args.promptTokens - cacheRead - cacheWrite5m - cacheWrite1h;
  const cost = callCostUsd(args.model, { input, output: args.completionTokens, cacheRead, cacheWrite5m, cacheWrite1h });
  const key = dayKey(args.now);
  const cutoff = dayKey(new Date(args.now.getTime() - PRUNE_AFTER_DAYS * 86_400_000));
  await withTx(async (tx) => {
    const [row] = await tx
      .select({ value: businessSettings.value })
      .from(businessSettings)
      .where(eq(businessSettings.key, KEY))
      .limit(1)
      .for("update");
    const bag = readBag(row?.value);

    const dayBucket = bag.days[key] ?? {};
    bag.days[key] = dayBucket;
    const tally = dayBucket[args.model] ?? { prompt: 0, completion: 0, turns: 0 };
    dayBucket[args.model] = tally;
    tally.usd = tallyCostUsd(args.model, tally) + cost.usd;
    tally.prompt += args.promptTokens;
    tally.completion += args.completionTokens;
    if (args.newTurn !== false) tally.turns += 1;
    tally.calls = (tally.calls ?? 0) + 1;
    tally.cacheRead = (tally.cacheRead ?? 0) + cacheRead;
    tally.cacheWrite5m = (tally.cacheWrite5m ?? 0) + cacheWrite5m;
    tally.cacheWrite1h = (tally.cacheWrite1h ?? 0) + cacheWrite1h;

    for (const k of Object.keys(bag.days)) if (k < cutoff) delete bag.days[k];

    await tx
      .insert(businessSettings)
      .values({ key: KEY, value: bag })
      .onConflictDoUpdate({
        target: businessSettings.key,
        set: { value: bag, updatedAt: new Date() },
      });
  });

  if (cost.known) return;
  console.error(`[ai] no price for model "${args.model}": counted at the highest price`);
  await alertOffice({
    type: "ai_unknown_model",
    title: "De assistent kreeg antwoord van een onbekend model",
    body: `Het model "${args.model.slice(0, 80)}" staat niet in de prijslijst. Het telt mee voor de hoogste prijs tot de lijst is aangevuld.`,
    actionUrl: "/admin/system",
  });
}

/* ----- per-tool usage (audit fix: usage was per-model only — no per-tool visibility) ----- */

export type AiToolUsageRow = { tool: string; completed: number; failed: number };

/**
 * Tool call counts from the audit trail (ai.tool_completed / ai.tool_failed), busiest first.
 * Token-attribution per tool isn't possible (tokens are per model call), but call/failure
 * counts answer "which tool is hot, which tool keeps failing?".
 */
export async function getAiToolUsage(args: {
  now: Date;
  windowDays?: number;
  limit?: number;
}): Promise<AiToolUsageRow[]> {
  const windowDays = args.windowDays ?? 30;
  const since = new Date(args.now.getTime() - windowDays * 86_400_000);
  const tool = sql<string>`${auditLog.after} ->> 'tool'`;
  const rows = await db
    .select({
      tool,
      completed: sql<number>`count(*) filter (where ${auditLog.action} = 'ai.tool_completed')`,
      failed: sql<number>`count(*) filter (where ${auditLog.action} = 'ai.tool_failed')`,
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.resource, "ai_tool"),
        gt(auditLog.createdAt, since),
        inArray(auditLog.action, ["ai.tool_completed", "ai.tool_failed"]),
      ),
    )
    .groupBy(tool)
    .orderBy(sql`count(*) desc`)
    .limit(args.limit ?? 8);
  return rows
    .filter((r) => Boolean(r.tool))
    .map((r) => ({ tool: r.tool, completed: Number(r.completed), failed: Number(r.failed) }));
}

/* ----- daily budget ceiling (audit fix: spend was tracked but never blocked) ----- */

export type AiBudgetState = {
  /** True → decline new assistant turns today. */
  limited: boolean;
  /** True → ≥80% of the ceiling but not over it (warn, still allow). */
  nearLimit: boolean;
  /** In dollars, over all chats together. */
  spent: number;
  limit: number;
};

/** Today's spend against the budget of one day. */
export async function checkAiBudget(now: Date): Promise<AiBudgetState> {
  const limit = dailyBudgetUsd();
  const [row] = await db
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, KEY))
    .limit(1);
  const spent = aggregateUsage(readBag(row?.value), dayKey(now)).usd;
  return { limited: spent >= limit, nearLimit: spent >= 0.8 * limit && spent < limit, spent, limit };
}

/** Warn the office when the budget is at 80% or used up. Callers fire-and-forget. */
export async function maybeNotifyAiBudget(b: AiBudgetState): Promise<void> {
  if (!b.limited && !b.nearLimit) return;
  const amounts = `$${b.spent.toFixed(2)} van $${b.limit.toFixed(2)}`;
  await alertOffice({
    type: "ai_budget_alert",
    title: b.limited ? "AI-dagbudget bereikt" : "AI-dagbudget bijna bereikt",
    body: b.limited
      ? `De assistent heeft vandaag ${amounts} gebruikt en beantwoordt morgen weer vragen. Wat al klaarstaat, kun je nu nog goedkeuren.`
      : `De assistent heeft vandaag ${amounts} gebruikt. Is het op, dan stopt hij tot morgen.`,
    actionUrl: "/admin/system",
  });
}

export type AiUsageSummary = {
  windowDays: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  turns: number;
  models: string[];
  cost: { amount: number; currency: string };
};

/** Rolling summary over the last `windowDays` (default 30), for the AI-tokens card. */
export async function getAiUsageSummary(args: { now: Date; windowDays?: number }): Promise<AiUsageSummary> {
  const windowDays = args.windowDays ?? 30;
  const fromKey = dayKey(new Date(args.now.getTime() - (windowDays - 1) * 86_400_000));
  const [row] = await db
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, KEY))
    .limit(1);
  const agg = aggregateUsage(readBag(row?.value), fromKey);
  return {
    windowDays,
    promptTokens: agg.prompt,
    completionTokens: agg.completion,
    totalTokens: agg.prompt + agg.completion,
    turns: agg.turns,
    models: [...agg.models],
    cost: { amount: agg.usd, currency: "USD" },
  };
}
