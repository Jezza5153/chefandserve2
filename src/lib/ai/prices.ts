/**
 * What a call to a model costs, in US dollars per million tokens.
 *
 * Every model that may stand in the settings has a row here. A call is counted on five
 * meters: fresh input, output, input read from the cache, and input written to the cache for
 * five minutes or for one hour.
 */
export type AiProvider = "openai" | "anthropic" | "fake";

export type Meters = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
};

type Model = {
  provider: AiProvider;
  price: Meters;
  /** The price of the whole call when its prompt is longer than this many tokens. */
  long?: { above: number; price: Meters };
};

/** Writing to the cache costs 1.25 times the input price for five minutes, twice for an hour. */
const claude = (input: number, output: number, cacheRead: number): Meters => ({
  input,
  output,
  cacheRead,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
});
/** OpenAI does not charge for writing to the cache. */
const openai = (input: number, output: number, cacheRead: number): Model => ({
  provider: "openai",
  price: { input, output, cacheRead, cacheWrite5m: input, cacheWrite1h: input },
});

const MODELS: Record<string, Model> = {
  "claude-opus-5-6": { provider: "anthropic", price: claude(4, 20, 0.2) },
  "claude-sonnet-5-6": { provider: "anthropic", price: claude(2, 10, 0.1) },
  "claude-haiku-5-5": {
    provider: "anthropic",
    price: claude(0.1, 0.5, 0.01),
    long: { above: 100_000, price: claude(0.5, 2.5, 0.05) },
  },
  // Claude hands a declined question to one of these by itself.
  "claude-opus-5-5": { provider: "anthropic", price: claude(4, 20, 0.2) },
  "claude-opus-5": { provider: "anthropic", price: claude(5, 25, 0.5) },
  "claude-opus-4-8": { provider: "anthropic", price: claude(5, 25, 0.5) },
  "claude-sonnet-5-5": { provider: "anthropic", price: claude(2, 10, 0.1) },
  "claude-sonnet-5": { provider: "anthropic", price: claude(2, 10, 0.2) },
  "gpt-5.4": openai(2.5, 15, 0.25),
  "gpt-5.4-mini": openai(0.75, 4.5, 0.075),
  "gpt-4o": openai(2.5, 10, 1.25),
  "gpt-4.1-mini": openai(0.4, 1.6, 0.1),
  fake: { provider: "fake", price: claude(0, 0, 0) },
};

const METERS = ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"] as const;

/** The highest price on each meter: what a model without a row counts as. */
const HIGHEST = Object.fromEntries(
  METERS.map((m) => [m, Math.max(...Object.values(MODELS).flatMap((x) => [x.price[m], x.long?.price[m] ?? 0]))]),
) as Meters;

/** Answers name the dated version of a model ("gpt-5.4-2026-03-05"); the price is the same. */
const find = (model: string): Model | undefined => MODELS[model] ?? MODELS[model.replace(/-\d{4}-?\d{2}-?\d{2}$/, "")];

/** The supplier of a model, or null when it is not in the price table. */
export function providerOfModel(model: string): AiProvider | null {
  return find(model)?.provider ?? null;
}

/** Cost of one call in dollars. `known` is false when the model has no price of its own. */
export function callCostUsd(model: string, tokens: Meters): { usd: number; known: boolean } {
  const row = find(model);
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite5m + tokens.cacheWrite1h;
  const price = !row ? HIGHEST : row.long && prompt > row.long.above ? row.long.price : row.price;
  return { usd: METERS.reduce((sum, m) => sum + (tokens[m] * price[m]) / 1_000_000, 0), known: Boolean(row) };
}
