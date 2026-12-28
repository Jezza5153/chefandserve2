/**
 * The settings of the assistant, read in one place: is it switched on, for whom, which supplier and
 * model answer, what may a day cost and what runs by itself at night. It only reads; whether a
 * question can be answered right now is `aiReady()` in read-model/assistant-ready.ts.
 *
 * A wrong value here stops the assistant, never the site: `assistantSetupProblem()` names it.
 */
import { providerOfModel, type AiProvider } from "@/lib/ai/prices";
import { env } from "@/lib/env";

/** Master switch — true once the assistant surfaces are live. */
export function aiEnabled(): boolean {
  return env.AI_ENABLED === "true";
}

/**
 * What runs by itself at night. Off until the setting says "true". Straight from the process, because
 * `env` does not know all four of these names.
 */
const switchedOn = (name: string) => process.env[name] === "true";

/** Reads new CVs and proposes what goes on the profile (also chefs.enrich_from_cv in the chat). */
export const cvProfilingEnabled = () => switchedOn("CV_AI_PROFILING_ENABLED");
/** Proposes what to remember from what an owner typed, and shows those proposals on /admin/assistant. */
export const memoryMiningEnabled = () => switchedOn("AI_MEMORY_MINING_ENABLED");
/** Tells the office about shifts that stay open, silent chefs and low ratings. */
export const watchdogEnabled = () => switchedOn("AI_WATCHDOG_ENABLED");
/** Fills the open places of the coming week as concepts. */
export const preplanEnabled = () => switchedOn("AI_PREPLAN_ENABLED");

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

/**
 * Does Claude look up the tools it seldom needs (AI_TOOL_SEARCH_ENABLED), instead of getting all of
 * them with every question? Only for the office: a portal has a handful.
 */
export const searchesTools = (audience: Audience): boolean =>
  env.AI_TOOL_SEARCH_ENABLED === "true" && aiProvider() === "anthropic" && (audience === "owner" || audience === "planner");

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
  for (const job of ["office", "portal", "cv", "fallback"] as const) {
    const model = modelFor(job);
    if (model && providerOfModel(model) !== provider) return `Het model "${model}" staat niet in de prijslijst.`;
  }
  if (provider !== "fake") {
    const key = aiKey();
    if (!key) return "Er is geen sleutel voor het taalmodel ingesteld.";
    const maker = key.startsWith("sk-ant-") ? "anthropic" : key.startsWith("sk-") ? "openai" : null;
    if (maker !== provider) return "De ingestelde sleutel hoort niet bij AI_PROVIDER.";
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
