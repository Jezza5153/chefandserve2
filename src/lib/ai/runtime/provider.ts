/**
 * The one place that connects a kind of work to a supplier: which model answers, what each call
 * cost, and what happens when a call fails. The rest of the assistant only knows a `Brain`.
 *
 * `aiReady()` comes first: this file expects working settings.
 */
import { recordAiFailure, recordAiSuccess } from "@/lib/ai/circuit-breaker";
import { aiKey, aiProvider, modelFor, type AiJob } from "@/lib/ai/config";
import { recordAiUsage } from "@/lib/ai/read-model/ai-usage";
import type { Brain } from "@/lib/ai/runtime/agent";
import { callOpenAi, createOpenAiBrain, type TokenUsage } from "@/lib/ai/runtime/openai-brain";
import { SupplierError } from "@/lib/ai/runtime/supplier-error";
import { rememberSupplierBlock } from "@/lib/ai/supplier-block";

/** Answers without a model: for a demo, a staging site or a test without a key. */
const fakeBrain: Brain = {
  async plan({ messages }) {
    const question = messages.findLast((m) => m.role === "user")?.content ?? "";
    return { kind: "final", text: `Dit is een proefantwoord zonder taalmodel. Je vroeg: "${question}"` };
  },
};

/** Counts every call by itself, so a question that fails halfway is counted too. */
function usageMeter() {
  let first = true;
  return async (usage: TokenUsage) => {
    const newTurn = first;
    first = false;
    await recordAiUsage({
      model: usage.model,
      promptTokens: usage.promptTokens,
      cacheReadTokens: usage.cachedTokens,
      completionTokens: usage.completionTokens,
      newTurn,
      now: new Date(),
    }).catch((err: unknown) => console.error("[ai] usage tally failed:", err instanceof Error ? err.message : err));
  };
}

/** Keeps the breaker and the block up to date with how a call went. */
async function watched<T>(call: () => Promise<T>): Promise<T> {
  try {
    const answer = await call();
    await recordAiSuccess();
    return answer;
  } catch (err) {
    if (err instanceof SupplierError) {
      console.error(`[ai] model call failed (${err.kind}):`, err.message);
      await recordAiFailure();
      if (err.kind === "no_credit" || err.kind === "bad_key") await rememberSupplierBlock(err.kind);
    }
    throw err;
  }
}

/** The brain for one question. A step the first model cannot do goes to the second model, once. */
export function createBrain(args: { job: AiJob; systemPrompt: string; cacheKey?: string }): Brain {
  if (aiProvider() === "fake") return fakeBrain;
  const onUsage = usageMeter();
  const brainOn = (model: string) =>
    createOpenAiBrain({
      apiKey: aiKey()!,
      model,
      systemPrompt: args.systemPrompt,
      promptCacheKey: args.cacheKey,
      maxCompletionTokens: 2000,
      onUsage,
    });
  const first = brainOn(modelFor(args.job)!);
  const second = modelFor("fallback");
  return {
    async plan(step) {
      try {
        return await watched(() => first.plan(step));
      } catch (err) {
        const worthATry = err instanceof SupplierError && (err.kind === "busy" || err.kind === "refused");
        if (!second || !worthATry) throw err;
        return await watched(() => brainOn(second).plan(step));
      }
    },
  };
}

/** One answer in a fixed JSON shape. Null when the model gave nothing usable. */
export async function askForJson(args: {
  job: AiJob;
  systemPrompt: string;
  question: string;
  schema: { name: string; strict: true; schema: object };
}): Promise<unknown> {
  if (aiProvider() === "fake") return null;
  const answer = await watched(() =>
    callOpenAi({
      apiKey: aiKey()!,
      onUsage: usageMeter(),
      payload: {
        model: modelFor(args.job)!,
        temperature: 0,
        messages: [
          { role: "system", content: args.systemPrompt },
          { role: "user", content: args.question },
        ],
        response_format: { type: "json_schema", json_schema: args.schema },
      },
    }),
  );
  const text = (answer as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content;
  try {
    return JSON.parse(text ?? "");
  } catch {
    return null;
  }
}
