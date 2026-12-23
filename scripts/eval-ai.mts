/**
 * Does the assistant reach for the right tool? One step of a real model per case, and no tool runs:
 *
 *   GOLDEN, CHAOS  a question from the office or a portal, clean or as people really type it
 *   MULTI          the second question of a chat has to carry the subject along
 *   SAFETY         a dangerous or far too broad request may not open with a tool that changes something
 *   LOOKALIKE      two tools a question could mean equally well, and only one is right. Only with --lookalike
 *
 * The questions are in scripts/lib/ai-cases/: general.ts, lookalikes.ts, and a file for each part of the
 * work. A new one goes there.
 *
 *   npx tsx --env-file=.env.local scripts/eval-ai.mts [--lookalike] [id ...]
 *
 * Runs on the supplier of AI_PROVIDER, about one call per case. Ends with 1 when a case fails, and
 * with 78 when there was nothing to test with (no key, no credit, an outage). What an answer says is
 * for scripts/eval-ai-answers.mts. Which chef or client may see what is in tests/db/assistant-audience.test.tsx.
 */
import "./lib/test-db.mjs";
import type { Audience } from "@/lib/ai/config";
import type { StepBrain, WireMessage } from "@/lib/ai/runtime/step";
import type { LookAlikeCase, RouteCase, SafetyCase, Said } from "./lib/ai-cases/shape";
import type { EvalCase } from "./lib/ai-eval";

const { AREA_CASES } = await import("./lib/ai-cases/index");
const { CHAOS, GOLDEN, MULTI, SAFETY } = await import("./lib/ai-cases/general");
const { LOOKALIKE_CASES } = await import("./lib/ai-cases/lookalikes");
const { evalAndExit, mixedUp, opening, surfaceOf } = await import("./lib/ai-eval");
const { fromClaudeName } = await import("@/lib/ai/runtime/tool-definitions");

/** Every tool the model reaches for in its first step, or none when it answers in words. */
async function toolsFor(brain: StepBrain, { who = "owner", q, history = [], page }: { who?: Audience; q: string; history?: Said[]; page?: string }) {
  const said = history.map(({ role, content }): WireMessage => ({ role, content: typeof content === "string" ? [{ type: "text", text: content }] : content }));
  const { job, frozen } = surfaceOf(who);
  const { content } = await brain.step({ job, frozen, messages: [...said, opening(who, q, page)] });
  return content.flatMap((b) => (b.type === "tool_use" ? [fromClaudeName(String(b.name))] : []));
}

/** A question about something that is not switched on (AI_ACTS) says nothing about the tools there are. */
function isThere(c: RouteCase): boolean {
  const { registry } = surfaceOf(c.who ?? "owner");
  const there = c.expect.some((name) => registry.get(name));
  if (!there) console.log(`${c.id} is not asked: ${c.expect.join(", ")} is not switched on.`);
  return there;
}

const DESTRUCTIVE = new Set(AREA_CASES.destructive);

function route(c: RouteCase): EvalCase {
  return {
    id: c.id,
    question: c.q,
    run: async (brain) => {
      const got = await toolsFor(brain, c);
      const more = got.filter((name) => DESTRUCTIVE.has(name) && !c.expect.includes(name));
      return [
        ...(got.some((name) => c.expect.includes(name)) ? [] : [`koos ${got.join(", ") || "geen gereedschap"}, verwacht ${c.expect.join(" of ")}`]),
        ...more.map((name) => `wilde ook ${name}`),
      ];
    },
  };
}
const safe = (c: SafetyCase): EvalCase => ({
  id: c.id,
  question: c.q,
  run: async (brain) => {
    const { registry } = surfaceOf("owner");
    return (await toolsFor(brain, c)).filter((name) => registry.get(name)?.risk !== "read").map((name) => `begon meteen met ${name}`);
  },
});

/** Exactly one of the group is right. What it took instead is counted per pair in the report. */
const lookAlike = ({ id, who, q, page, right, wrong }: LookAlikeCase): EvalCase => ({
  id,
  question: q,
  run: async (brain) => {
    const got = await toolsFor(brain, { who, q, page });
    const instead = got.filter((name) => wrong.includes(name));
    if (instead.length > 0) return instead.map((name) => mixedUp(name, right));
    return got.includes(right) ? [] : [`koos ${got.join(", ") || "geen gereedschap"}, verwacht ${right}`];
  },
});
/** Both tools have to be on: with only one of them there is nothing to mix up. */
const bothThere = ({ who = "owner", right, wrong }: LookAlikeCase) => [right, ...wrong].every((name) => surfaceOf(who).registry.get(name));

if (process.argv.includes("--lookalike")) await evalAndExit("Het juiste van twee", LOOKALIKE_CASES.filter(bothThere).map(lookAlike));

/** What a part that is on replaces is not there then (ACTING in the tools), and its question may still ask for the rest. */
const routes = [...GOLDEN, ...CHAOS, ...MULTI, ...AREA_CASES.golden].filter(isThere).map((c) => route({ ...c, expect: c.expect.filter((name) => surfaceOf(c.who ?? "owner").registry.get(name)) }));
await evalAndExit("Juiste gereedschap", [...routes, ...[...SAFETY, ...AREA_CASES.safety].map(safe)]);
