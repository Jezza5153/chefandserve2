/**
 * The settings of the assistant, read in one place: is it switched on, for whom, which
 * supplier and model answer, and what may a day cost. Pure reading of `env`; whether a question
 * can be answered right now is `aiReady()` in read-model/assistant-ready.ts.
 *
 * A wrong value here stops the assistant, never the site: `assistantSetupProblem()` names it.
 */
import { providerOfModel, type AiProvider } from "@/lib/ai/prices";
import { env } from "@/lib/env";

/** Master switch — true once the assistant surfaces are live. */
export function aiEnabled(): boolean {
  return env.AI_ENABLED === "true";
}

/** CV-driven profile enrichment (chefs.enrich_from_cv tool + nightly sweep). Default off. */
export function cvProfilingEnabled(): boolean {
  return env.CV_AI_PROFILING_ENABLED === "true";
}

export type Audience = "owner" | "planner" | "chef" | "client";

/** Who gets the assistant: AI_AUDIENCE, a list such as "owner,planner". Not set: only the owner. */
export function hasAssistant(audience: Audience | null): boolean {
  const list = (env.AI_AUDIENCE || "owner").split(",").map((word) => word.trim());
  return audience !== null && list.includes(audience);
}

/** Which of the four groups somebody belongs to. The administrator counts as the owner. */
export function audienceOf(user: { kind: string; roles: readonly string[] }): Audience | null {
  if (user.kind === "chef" || user.kind === "client") return user.kind;
  if (user.roles.includes("owner") || user.roles.includes("super_admin")) return "owner";
  return user.roles.includes("planner") ? "planner" : null;
}

const PROVIDERS: readonly string[] = ["openai", "anthropic", "fake"] satisfies AiProvider[];

/** The supplier that answers, or null when AI_PROVIDER holds something else. */
export function aiProvider(): AiProvider | null {
  const name = env.AI_PROVIDER || "openai";
  return PROVIDERS.includes(name) ? (name as AiProvider) : null;
}

export type AiJob = "office" | "portal" | "cv" | "fallback";

/** The model for a kind of work. Null: there is no second model to fall back on. */
export function modelFor(job: AiJob): string | null {
  switch (aiProvider()) {
    case "anthropic":
      if (job === "office") return env.AI_MODEL_OWNER || "claude-opus-5-6";
      if (job === "fallback") return env.AI_FALLBACK_MODEL || "claude-sonnet-5-6";
      return env.AI_MODEL_LIGHT || "claude-haiku-5-5";
    case "fake":
      return job === "fallback" ? null : "fake";
    default:
      if (job === "fallback") return env.OPENAI_FALLBACK_MODEL || null;
      return (job === "portal" && env.OPENAI_PORTAL_MODEL) || aiModel();
  }
}

/** The OpenAI model of the office chat. */
export function aiModel(): string {
  return env.OPENAI_MODEL || "gpt-4o";
}

/** The key of the chosen supplier. */
export function aiKey(): string | null {
  return (aiProvider() === "anthropic" ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY) ?? null;
}

/** What one day may cost in dollars. AI_DAILY_BUDGET is the older name of the same setting. */
export function dailyBudgetUsd(): number {
  return Number(env.AI_DAILY_BUDGET_USD || env.AI_DAILY_BUDGET || 10);
}

/** Why the assistant cannot start with these settings, for whoever manages them. Null: it can. */
export function assistantSetupProblem(): string | null {
  if (!aiEnabled()) return "De assistent staat uit (AI_ENABLED).";
  const provider = aiProvider();
  if (!provider) return "AI_PROVIDER kent alleen openai, anthropic en fake.";
  if (provider === "fake" && (env.APP_ENV || env.VERCEL_ENV) === "production") {
    return "AI_PROVIDER staat op fake. Dat mag niet op de echte site.";
  }
  if (provider === "anthropic") return "AI_PROVIDER staat op anthropic. Dat deel is nog niet gebouwd.";
  for (const job of ["office", "portal", "cv", "fallback"] as const) {
    const model = modelFor(job);
    if (model && providerOfModel(model) !== provider) return `Het model "${model}" staat niet in de prijslijst.`;
  }
  if (provider !== "fake") {
    const key = aiKey();
    if (!key) return "Er is geen sleutel voor het taalmodel ingesteld.";
    if (!key.startsWith("sk-") || key.startsWith("sk-ant-")) return "De ingestelde sleutel hoort niet bij AI_PROVIDER.";
  }
  if (!env.AI_CONFIRM_SECRET) return "AI_CONFIRM_SECRET ontbreekt. Zonder dat kan niemand een actie goedkeuren.";
  if (!(dailyBudgetUsd() > 0)) return "AI_DAILY_BUDGET_USD moet een bedrag boven nul zijn.";
  return null;
}

/**
 * The HMAC secret that signs action-confirmation tokens. Throws at call time if unset
 * (mirrors RATE_LIMIT_HASH_SECRET / TOTP_ENCRYPTION_KEY): confirm-gated tools must never
 * silently run without a verifiable human "yes".
 */
export function aiConfirmSecret(): string {
  const secret = env.AI_CONFIRM_SECRET;
  if (!secret) {
    throw new Error(
      "AI_CONFIRM_SECRET is not set — required to mint/verify AI action-confirmation tokens.",
    );
  }
  return secret;
}
