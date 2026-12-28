/**
 * The one place that connects a kind of work to a supplier: which brain answers, what each call
 * cost, and what happens when a call fails. The rest of the assistant only knows a `StepBrain`.
 *
 * `aiReady()` comes first: this file expects working settings.
 */
import { recordAiFailure, recordAiSuccess } from "@/lib/ai/circuit-breaker";
import { aiKey, aiProvider, modelFor, type AiJob } from "@/lib/ai/config";
import { alertOffice } from "@/lib/ai/office-alert";
import { recordAiUsage } from "@/lib/ai/read-model/ai-usage";
import { askJson, createAnthropicBrain } from "@/lib/ai/runtime/anthropic-brain";
import { callOpenAi, createOpenAiBrain } from "@/lib/ai/runtime/openai-brain";
import type { StepAnswer, StepBrain, StepRequest } from "@/lib/ai/runtime/step";
import { SupplierError, type SupplierErrorKind } from "@/lib/ai/runtime/supplier-error";
import { rememberSupplierBlock } from "@/lib/ai/supplier-block";

/** Answers without a model: for a demo, a staging site or a test without a key. */
const fakeBrain: StepBrain = {
  async step({ messages }) {
    const text = `Dit is een proefantwoord zonder taalmodel. Je vroeg: "${messages.at(-1)?.content.at(-1)?.text ?? ""}"`;
    return { model: "fake", content: [{ type: "text", text }], stopReason: "end_turn", requestId: null, usage: [] };
  },
};

/** `newTurn`: the first call that costs something counts as a question of a person. */
type Meter = { newTurn: boolean };

/** Every model that worked on it, at its own price. */
async function count(usage: StepAnswer["usage"], meter: Meter): Promise<void> {
  for (const { model, tokens } of usage) {
    const { newTurn } = meter;
    meter.newTurn = false;
    await recordAiUsage({
      model,
      promptTokens: tokens.input + tokens.cacheRead + tokens.cacheWrite5m + tokens.cacheWrite1h,
      completionTokens: tokens.output,
      cacheReadTokens: tokens.cacheRead,
      cacheWrite5mTokens: tokens.cacheWrite5m,
      cacheWrite1hTokens: tokens.cacheWrite1h,
      newTurn,
      now: new Date(),
    }).catch((err: unknown) => console.error("[ai] usage tally failed:", err instanceof Error ? err.message : err));
  }
}

/** What the office has to know of a failure that does not pass by itself. */
const ALERTS: Partial<Record<SupplierErrorKind, { title: string; body: string }>> = {
  bad_request: {
    title: "Er zit een fout in de assistent",
    body: "Het taalmodel neemt een vraag niet aan. Dit gaat niet vanzelf over. Geef het door aan de beheerder; de details staan in het log.",
  },
  other_conversation: {
    title: "Een gesprek met de assistent moest opnieuw beginnen",
    body: "Het taalmodel nam het oude gesprek niet meer aan. Gebeurt dit vaker, geef het dan door aan de beheerder; de details staan in het log.",
  },
};

async function reportFailure({ kind, message }: SupplierError): Promise<void> {
  console.error(`[ai] model call failed (${kind}):`, message);
  const alert = ALERTS[kind];
  if (kind === "no_credit" || kind === "bad_key" || kind === "over_budget") await rememberSupplierBlock(kind);
  else if (alert) await alertOffice({ type: `ai_${kind}`, ...alert, actionUrl: "/admin/assistant" });
  else await recordAiFailure();
}

/** One call. What it cost is counted before anything else, also when it failed. */
async function watched<T extends Pick<StepAnswer, "usage">>(
  meter: Meter,
  call: (onLost: NonNullable<StepRequest["onLost"]>) => Promise<T>,
): Promise<T> {
  const spent: StepAnswer["usage"] = [];
  const onLost = (usage: StepAnswer["usage"]) => void spent.push(...usage);
  try {
    const answer = await call(onLost)
      .then((done) => (onLost(done.usage), done))
      .finally(() => count(spent, meter));
    await recordAiSuccess();
    return answer;
  } catch (err) {
    if (err instanceof SupplierError) {
      await reportFailure(err).catch((e: unknown) => console.error("[ai] report failed:", e instanceof Error ? e.message : e));
    }
    throw err;
  }
}

/** The brain for one question, or for what comes after an approval: that is not a new question. */
export function createBrain({ newQuestion = true } = {}): StepBrain {
  const provider = aiProvider();
  if (provider === "fake") return fakeBrain;
  const meter = { newTurn: newQuestion };
  const options = { key: aiKey()!, modelFor };
  const brain = provider === "anthropic" ? createAnthropicBrain(options) : createOpenAiBrain(options);
  return { step: (request) => watched(meter, (onLost) => brain.step({ ...request, onLost })) };
}

/** One answer in a fixed JSON shape. Null when the model gave nothing usable. */
export async function askForJson({
  job,
  systemPrompt,
  question,
  schema,
}: {
  job: AiJob;
  systemPrompt: string;
  question: string;
  schema: { name: string; strict: true; schema: object };
}): Promise<unknown> {
  const provider = aiProvider();
  if (provider === "fake") return null;
  const key = aiKey()!;
  if (provider === "anthropic") {
    const args = { job, system: systemPrompt, question, schema: schema.schema };
    const answer = await watched({ newTurn: true }, (onLost) => askJson({ key, modelFor }, { ...args, onLost }));
    return answer.ok ? answer.value : null;
  }
  const { content } = await watched({ newTurn: true }, () =>
    callOpenAi(
      { key },
      {
        model: modelFor(job)!,
        temperature: 0,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: question },
        ],
        response_format: { type: "json_schema", json_schema: schema },
      },
    ),
  );
  try {
    return JSON.parse(String(content[0]?.text));
  } catch {
    return null;
  }
}
