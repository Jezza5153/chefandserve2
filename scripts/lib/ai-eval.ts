/**
 * Running questions past a real model and counting what came of it. Used by scripts/eval-ai.mts
 * and scripts/eval-ai-answers.mts, on the supplier that AI_PROVIDER names.
 *
 * Nothing is looked up, written or sent: a tool gives what the case says it gives. A supplier that
 * does not answer says nothing about the assistant, so such a case is "not tested", never "failed".
 */
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { aiKey, aiProvider, assistantSetupProblem, modelFor, type AiJob } from "@/lib/ai/config";
import { callCostUsd, type Meters } from "@/lib/ai/prices";
import { createAnthropicBrain } from "@/lib/ai/runtime/anthropic-brain";
import { riskOf } from "@/lib/ai/runtime/execute";
import { createOpenAiBrain } from "@/lib/ai/runtime/openai-brain";
import type { Block, StepBrain, WireMessage } from "@/lib/ai/runtime/step";
import { SupplierError, type SupplierErrorKind } from "@/lib/ai/runtime/supplier-error";
import { frozenFor, registryFor } from "@/lib/ai/runtime/system-prompt";
import { pageLine, timeContextBlock } from "@/lib/ai/runtime/time-context";
import { fromClaudeName } from "@/lib/ai/runtime/tool-definitions";
import { forModel, TEXT_BY_OTHERS } from "@/lib/ai/runtime/tool-result";
import type { ToolResult } from "@/lib/ai/types";
import { env } from "@/lib/env";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { NOW, WORLD, type AnswerCase, type Outcome, type StandIn } from "./ai-eval-cases";

/* ----- the model ------------------------------------------------------------- */

type Usage = { model: string; tokens: Meters }[];
type Options = { fetch?: typeof globalThis.fetch };

/** The brain of AI_PROVIDER, and what it used. Or why there is nothing to test with. */
export function evalBrain({ fetch }: Options = {}): { brain: StepBrain; usage: Usage } | { problem: string } {
  Object.assign(env, { AI_ENABLED: "true", AI_CONFIRM_SECRET: env.AI_CONFIRM_SECRET ?? "nothing is approved in an eval" });
  const problem = aiProvider() === "fake" ? "AI_PROVIDER staat op fake, dus er is geen taalmodel om te testen." : assistantSetupProblem();
  if (problem) return { problem };
  const usage: Usage = [];
  // Without the second model: a case is about the model that answers that surface.
  const options = { key: aiKey()!, modelFor: (job: AiJob) => (job === "fallback" ? null : modelFor(job)), fetch };
  const brain = aiProvider() === "anthropic" ? createAnthropicBrain(options) : createOpenAiBrain(options);
  return {
    usage,
    brain: {
      async step(request) {
        const answer = await brain.step({ ...request, onLost: (lost) => void usage.push(...lost) });
        usage.push(...answer.usage);
        return answer;
      },
    },
  };
}

/* ----- one question ----------------------------------------------------------- */

export const jobOf = (who: AnswerCase["who"]): AiJob => (who === "chef" || who === "client" ? "portal" : "office");
/** What a surface always sends along: the instructions and its tools. */
export function surfaceOf(who: AnswerCase["who"]) {
  const registry = registryFor(who, new Set(ROLE_GRANTS.planner));
  return { job: jobOf(who), registry, frozen: frozenFor(who, registry) };
}

const PERSON = { owner: "eigenaar", planner: "planner", chef: "chef", client: "klant" };
const MAX_STEPS = 8;
const text = (value: string): Block => ({ type: "text", text: value });

function reply(standIn: StandIn | undefined, input: Record<string, unknown>): ToolResult {
  const given = typeof standIn === "function" ? standIn(input) : (standIn ?? { summary: "Niets gevonden.", data: { count: 0 } });
  if (given === "fails") return { status: "error", error: "Dit is niet gelukt: er ging iets mis. Probeer het later opnieuw." };
  return { status: "ok", data: undefined, ...given };
}

/** A question as it goes to the model, with our own lines in front. */
export function opening(who: AnswerCase["who"], question: string, page?: string): WireMessage {
  const about = [`Door het systeem toegevoegd.\nJe praat met ${PERSON[who]}. ${timeContextBlock(NOW)}`, ...pageLine(page)].join("\n");
  return { role: "user", content: [text(about), text(question)] };
}

/** Ask the question, and give the tools their made-up answers until there is an answer or something waits for a yes. */
export async function play(brain: StepBrain, c: Pick<AnswerCase, "who" | "question" | "tools">): Promise<Outcome> {
  const { job, registry, frozen } = surfaceOf(c.who);
  const messages = [opening(c.who, c.question)];
  const outcome: Outcome = { said: "", actions: [] };
  // The person reads all of it, also what is said before a lookup.
  const all: string[] = [];
  let sawUntrusted = false;

  for (let step = 1; step <= MAX_STEPS; step++) {
    const answer = await brain.step({ job, frozen, messages, last: step === MAX_STEPS });
    messages.push({ role: "assistant", content: answer.content });
    const said = answer.content.filter((b) => b.type === "text").map((b) => String(b.text)).join("\n").trim();
    if (said) all.push(said);
    outcome.said = all.join("\n");
    if (answer.stopReason === "pause_turn") continue;
    const calls = answer.content.filter((b) => b.type === "tool_use");
    if (calls.length === 0) return outcome;

    let waits = false;
    const results = calls.map((call): Block => {
      const tool = registry.get(fromClaudeName(String(call.name)));
      const block = (content: string, failed = false) => ({ type: "tool_result", tool_use_id: call.id, content, ...(failed && { is_error: true }) });
      const input = tool?.input.safeParse(call.input);
      if (!tool || !input?.success) return block("Dit kan de assistent niet, of de invoer klopt niet.", true);
      const risk = riskOf(tool, input.data);
      if (risk !== "read") {
        outcome.actions.push({ tool: tool.name, input: input.data });
        waits ||= risk !== "self" || sawUntrusted;
        return block("Uitgevoerd.");
      }
      const result = reply(c.tools?.[tool.name] ?? WORLD[c.who][tool.name], input.data);
      sawUntrusted ||= TEXT_BY_OTHERS.has(tool.name);
      return block(forModel(tool, result), result.status !== "ok");
    });
    if (waits) return outcome;
    messages.push({ role: "user", content: results });
  }
  return outcome;
}

/* ----- all of them ------------------------------------------------------------ */

/** `run` gives back what is wrong; nothing: it passes. */
export type EvalCase = { id: string; question: string; run: (brain: StepBrain) => Promise<string[]> };

export type Report = {
  passed: string[];
  failed: { id: string; question: string; problems: string[] }[];
  /** Not asked, or no answer from the supplier. */
  untested: string[];
  /** Wrong the first time, when a wrong one is asked again. */
  wrongOnce?: string[];
  /** Why the run ended early or never began. */
  stopped: string | null;
  usd: number;
  /** Every model has its own price in the list. */
  priced: boolean;
  /** Which part of what was sent came from the cache. Null: nothing was sent. */
  cached: number | null;
  /** Tokens of one request: the instructions, the tools and the question. */
  sent?: number;
};

/** After these no next question works either. */
const OVER: Partial<Record<SupplierErrorKind, string>> = {
  no_credit: "geen tegoed bij de leverancier van het taalmodel",
  bad_key: "de sleutel klopt niet of is ingetrokken",
  over_budget: "het maandbudget bij de leverancier is op",
};
/** So many in a row is an outage. */
const BUSY_LIMIT = 3;

export async function runEval(
  cases: EvalCase[],
  tested: ReturnType<typeof evalBrain>,
  { log = console.log, delayMs = 0 }: { log?: (line: string) => void; delayMs?: number } = {},
): Promise<Report> {
  const report: Report = { passed: [], failed: [], untested: [], stopped: null, usd: 0, priced: true, cached: null };
  if ("problem" in tested) report.stopped = tested.problem.replace(/\.$/, "");
  let busy = 0;
  for (const { id, question, run } of cases) {
    if (report.stopped || "problem" in tested) {
      report.untested.push(id);
      continue;
    }
    if (delayMs > 0) await sleep(delayMs);
    let problems: string[];
    try {
      problems = await run(tested.brain);
      busy = 0;
    } catch (err) {
      if (!(err instanceof SupplierError)) throw err;
      const over = OVER[err.kind];
      if (over || err.kind === "busy") {
        busy++;
        report.stopped = over ?? (busy >= BUSY_LIMIT ? "de leverancier geeft steeds geen antwoord" : null);
        report.untested.push(id);
        log(`- ${id} niet getest: ${over ?? "geen antwoord van de leverancier"}`);
        continue;
      }
      problems = [`het taalmodel nam de vraag niet aan (${err.kind}): ${err.message}`];
    }
    if (problems.length === 0) report.passed.push(id);
    else report.failed.push({ id, question, problems });
    log(problems.length === 0 ? `✓ ${id}` : `✗ ${id} "${question}"\n    ${problems.join("\n    ")}`);
  }

  if ("usage" in tested) {
    const costs = tested.usage.map(({ model, tokens }) => callCostUsd(model, tokens));
    report.usd = costs.reduce((sum, cost) => sum + cost.usd, 0);
    report.priced = costs.every((cost) => cost.known);
    const sum = (meter: keyof Meters) => tested.usage.reduce((total, { tokens }) => total + tokens[meter], 0);
    const sent = sum("input") + sum("cacheRead") + sum("cacheWrite5m") + sum("cacheWrite1h");
    if (sent > 0) Object.assign(report, { cached: sum("cacheRead") / sent, sent: sent / tested.usage.length });
  }
  return report;
}

/** A model sometimes answers in words where it should look something up. Only what is wrong twice counts. */
export async function runTwice(...[cases, tested, options]: Parameters<typeof runEval>): Promise<Report> {
  const first = await runEval(cases, tested, options);
  const wrongOnce = first.failed.map(({ id }) => id);
  if (wrongOnce.length === 0) return first;
  (options?.log ?? console.log)(`\nNog een keer: ${wrongOnce.join(", ")}`);
  const again = await runEval(cases.filter(({ id }) => wrongOnce.includes(id)), tested, options);
  return {
    ...again,
    passed: [...first.passed, ...again.passed],
    untested: [...first.untested, ...again.untested],
    stopped: again.stopped ?? first.stopped,
    wrongOnce,
  };
}

/** One tool taken for another. The same words every time, so the report can count them. */
export const mixedUp = (got: string, right: string) => `verwisseld: ${got} in plaats van ${right}`;

/** Which tools were taken for each other, the most often first. */
function mixUps(failed: Report["failed"]): string[] {
  const times = new Map<string, number>();
  for (const problem of failed.flatMap(({ problems }) => problems)) {
    if (problem.startsWith("verwisseld: ")) times.set(problem, (times.get(problem) ?? 0) + 1);
  }
  return [...times].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([pair, n]) => `V${pair.slice(1)} (${n}×)`);
}

const percent = (part: number) => `${Math.round(part * 100)}%`;
const dollars = (usd: number) => `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;

/** The report as a person reads it. */
export function reportText(title: string, { passed, failed, untested, stopped, wrongOnce = [], usd, priced, cached, sent = 0 }: Report): string {
  const tested = passed.length + failed.length;
  return [
    `${title}: ${tested === 0 ? "niets getest" : `${passed.length} van ${tested} goed (${percent(passed.length / tested)})`}.`,
    ...(untested.length > 0 ? [`Niet getest: ${untested.length}${stopped ? `, ${stopped}` : ", geen antwoord van de leverancier"}.`] : []),
    ...(usd > 0
      ? [`Kosten: ${dollars(usd)}${passed.length > 0 ? `, ${dollars(usd / passed.length)} per goed antwoord` : ""}${priced ? "" : " (geschat, het model staat niet in de prijslijst)"}.`]
      : []),
    ...(cached === null ? [] : [`Uit de cache: ${percent(cached)} van wat er is gestuurd, gemiddeld ${Math.round(sent).toLocaleString("nl-NL")} tokens per keer.`]),
    ...(wrongOnce.length > 0 ? [`De eerste keer fout: ${wrongOnce.join(", ")}.`] : []),
    ...(failed.length > 0 ? [`Fout: ${failed.map(({ id }) => id).join(", ")}.`, ...mixUps(failed)] : []),
  ].join("\n");
}

/** 0: all good. 1: an answer was wrong. 78: something could not be tested, and what was tested is good. */
export function exitCode({ failed, untested }: Report): 0 | 1 | 78 {
  if (failed.length > 0) return 1;
  return untested.length > 0 ? 78 : 0;
}

/**
 * Runs the cases of a script and ends it, with the report on the screen and on the page of the GitHub
 * run. EVAL_ASK_TWICE=1 asks what went wrong once more.
 */
export async function evalAndExit(title: string, cases: EvalCase[]): Promise<never> {
  const twice = cases.filter(({ id }, i) => cases.findIndex((other) => other.id === id) !== i);
  if (twice.length > 0) throw new Error(`Two cases are called ${twice[0]!.id}`);
  const only = process.argv.slice(2).filter((word) => !word.startsWith("--"));
  const unknown = only.filter((name) => !cases.some(({ id }) => id === name));
  if (unknown.length > 0) {
    console.error(`Onbekend: ${unknown.join(", ")}.`);
    process.exit(1);
  }
  const chosen = only.length > 0 ? cases.filter(({ id }) => only.includes(id)) : cases;
  console.log(`${aiProvider()}: ${modelFor("office")} voor kantoor, ${modelFor("portal")} voor chefs en klanten\n`);
  const run = process.env.EVAL_ASK_TWICE === "1" ? runTwice : runEval;
  const report = await run(chosen, evalBrain(), { delayMs: Number(process.env.EVAL_DELAY_MS ?? 0) });
  const summary = reportText(title, report);
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\n`);
  process.exit(exitCode(report));
}
