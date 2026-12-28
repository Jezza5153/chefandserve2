/**
 * The loop of the assistant, the same for every supplier and every surface: a step of the model,
 * then the tools it called, until it has answered or a card waits for the person.
 *
 * Every tool goes through `executeTool`. What changes something outside goes on a card, with what the
 * database says about it. An internal change runs by itself, unless text by others was read earlier in
 * the same chat: then it goes on a card too. While somebody views as another person nothing runs but
 * lookups.
 */
import { aiConfirmSecret, type AiJob } from "@/lib/ai/config";
import { aiReady } from "@/lib/ai/read-model/assistant-ready";
import { fingerprintOf, prepareAction } from "@/lib/ai/runtime/action-card";
import { aiAuditSink } from "@/lib/ai/runtime/audit-sink";
import { doing } from "@/lib/ai/runtime/doing";
import { executeTool, riskOf } from "@/lib/ai/runtime/execute";
import type { StepBrain, StepRequest } from "@/lib/ai/runtime/step";
import {
  appendAnswer,
  appendResults,
  endWithoutAnswer,
  finishAction,
  holdsTurn,
  noteSubjects,
  releaseTurn,
  REST_FAILED,
  TurnLostError,
  wire,
  type Call,
  type Prepared,
  type Turn,
} from "@/lib/ai/runtime/store";
import { subjectsIn } from "@/lib/ai/runtime/subjects";
import { SupplierError, type SupplierErrorKind } from "@/lib/ai/runtime/supplier-error";
import { fromClaudeName } from "@/lib/ai/runtime/tool-definitions";
import { forModel, forPerson, readTextByOthers, TEXT_BY_OTHERS } from "@/lib/ai/runtime/tool-result";
import type { ToolRegistry } from "@/lib/ai/tools/registry";
import type { AiActor, ToolContext, ToolResult } from "@/lib/ai/types";
import { env } from "@/lib/env";
import { buildShortlistEnvelope } from "@/lib/shortlist-envelope";

/** The last step has to be an answer. */
const MAX_STEPS = 8;
/** The whole request. The function ends at 300 seconds, and what happened still has to be stored. */
const LIMIT_MS = 270_000;
/** How often it looks whether somebody pressed stop, which can arrive at another server than this one. */
const LOOK_MS = 1_000;
/** After these the supplier would not take the same chat with the next question either. */
const SPOILED: readonly SupplierErrorKind[] = ["other_conversation", "bad_request", "refused"];

/** Why nothing is carried out during "Bekijk als". */
export const VIEWING_AS = "Je bekijkt het systeem als iemand anders. Stop daarmee om iets uit te voeren.";

/** The settings, the budget or an outage stop the assistant halfway. The message is for the person. */
export class NotReadyError extends Error {}

export type Work = {
  brain: StepBrain;
  job: AiJob;
  actor: AiActor;
  registry: ToolRegistry;
  /** When the request began. */
  since: number;
  /** This person views the system as somebody else. */
  viewingAs: boolean;
  /** Something was already done in this question. */
  done?: boolean;
  /** What it does now, in Dutch. The text before it is finished. */
  onDoing?: (text: string) => void;
} & Pick<StepRequest, "onText" | "onReset">;

/**
 * Go on from the last message until there is an answer or a card. When it breaks off, the chat gets
 * a line that says so, and one that is not taken back is closed. It only throws when nothing was done
 * yet: then the question can be asked again. After a stop, or when the chat was cleared, it writes
 * nothing more and throws a `TurnLostError`.
 */
export async function think(turn: Turn, work: Work): Promise<void> {
  const limit = AbortSignal.timeout(Math.max(0, work.since + LIMIT_MS - Date.now()));
  const stopped = new AbortController();
  const look = setInterval(() => {
    // When the database does not answer, the next look will.
    holdsTurn(turn).then((ours) => ours || stopped.abort(new TurnLostError()), () => {});
  }, LOOK_MS);
  const progress = { done: work.done ?? false };
  try {
    await steps(turn, work, progress, AbortSignal.any([stopped.signal, limit]));
  } catch (err) {
    if (stopped.signal.aborted) throw stopped.signal.reason;
    if (err instanceof TurnLostError) throw err;
    const why = limit.aborted ? new SupplierError("busy", "no answer within the time of a request") : err;
    await endWithoutAnswer(turn, progress.done ? REST_FAILED : "Niet gelukt.");
    if (why instanceof SupplierError && SPOILED.includes(why.kind)) await releaseTurn(turn, { newThread: true });
    if (!progress.done) throw why;
    console.error("[ai] the rest of a question failed:", why instanceof Error ? why.message : why);
  } finally {
    clearInterval(look);
  }
}

const gateNow = () => ({ auditSink: aiAuditSink, confirmSecret: aiConfirmSecret(), askFirst: true });

/** What a call is, before anything runs: a card, a reason why not, or a tool that can run. */
export async function prepareCall(
  { actor, registry, viewingAs }: Pick<Work, "actor" | "registry" | "viewingAs">,
  /** Text by others was read in this chat. */
  sawUntrusted: boolean,
  { name, input }: { name: string; input: unknown },
): Promise<Prepared> {
  const ctx: ToolContext = { actor, channel: "dashboard" };
  const tool = registry.get(fromClaudeName(name));
  const refuse = (error: string, content = error) => ({ content, outcome: `Niet klaargezet: ${error}` });
  if (!tool) return { tool: name, risk: "read", input, refused: refuse("Dit kan de assistent niet (meer).") };
  const parsed = tool.input.safeParse(input);
  const risk = parsed.success ? riskOf(tool, parsed.data) : tool.risk;
  const call = { tool: tool.name, risk, input, sawUntrusted: sawUntrusted || TEXT_BY_OTHERS.has(tool.name) };
  if (viewingAs && risk !== "read") {
    await aiAuditSink({ kind: "blocked", tool: tool.name, risk, actor, channel: ctx.channel, reason: "viewing_as" });
    return { ...call, refused: { content: VIEWING_AS, outcome: `${tool.title}: niet uitgevoerd. ${VIEWING_AS}` } };
  }
  if (risk === "read" || (risk === "self" && !sawUntrusted)) return call;
  const allowed = await executeTool(tool, input, ctx, gateNow());
  if (allowed.status !== "needs_confirmation") return { ...call, refused: refuse(forPerson(allowed), forModel(tool, allowed)) };
  const prepared = await prepareAction(tool, input, actor.requestedByUserId);
  if (!prepared.ok) return { ...call, refused: refuse(prepared.error) };
  return { ...call, input: prepared.input, card: prepared.card, fingerprint: fingerprintOf(prepared.card) };
}

async function steps(turn: Turn, work: Work, progress: { done: boolean }, signal: AbortSignal): Promise<void> {
  const { brain, job, actor, registry, viewingAs, onDoing, onText, onReset } = work;
  const ctx: ToolContext = { actor, channel: "dashboard" };
  const gate = gateNow();
  let sawUntrusted = false;
  const ran: { tool: string; input: unknown; result: ToolResult }[] = [];
  const prepare = (call: { name: string; input: unknown }) => prepareCall(work, sawUntrusted, call);

  const noteWho = async (text: string) => noteSubjects(turn.threadId, await subjectsIn(text));
  const run = async (call: Call): Promise<void> => {
    const tool = registry.get(call.tool)!;
    const result = await executeTool(tool, call.input, { ...ctx, actionId: call.id }, { ...gate, askFirst: false });
    const content = forModel(tool, result);
    ran.push({ tool: tool.name, input: call.input, result });
    const worked = result.status === "ok";
    const wroteDown = worked && tool.risk === "self";
    if (wroteDown) progress.done = true;
    await noteWho([content, ...((worked && result.about) || [])].join(" "));
    await finishAction(call.id, worked ? "done" : "failed", {
      content,
      ...(wroteDown && { outcome: result.summary, undo: result.undo }),
    });
  };

  for (let step = 1; step <= MAX_STEPS; step++) {
    const messages = await wire(turn);
    sawUntrusted = readTextByOthers(messages);
    const next = async (first: boolean) => {
      const state = first ? null : await aiReady();
      if (state?.ready === false) throw new NotReadyError(state.message);
      return brain.step({ job, frozen: turn.frozen, messages, last: step === MAX_STEPS, onText, onReset, signal });
    };
    let answer = await next(step === 1);
    if (answer.stopReason === "schema_enforcement_failed") {
      onReset?.();
      answer = await next(false);
      if (answer.stopReason === "schema_enforcement_failed") {
        throw new SupplierError("refused", `${answer.model}: the input of a tool did not fit twice (${answer.requestId})`);
      }
    }

    const wanted = answer.content.filter((block) => block.type === "tool_use");
    const final = wanted.length === 0;
    if (!final || answer.stopReason === "pause_turn") {
      const tools = wanted.flatMap(({ name }) => registry.get(fromClaudeName(String(name))) ?? []);
      onDoing?.(doing(viewingAs ? tools.filter((tool) => tool.risk === "read") : tools));
    }
    const shortlist = final && env.AI_SHORTLIST_ACTIONS_ENABLED === "true" ? buildShortlistEnvelope(ran) : null;
    const calls = await appendAnswer(turn, answer, prepare, shortlist);
    if (answer.stopReason === "pause_turn") continue;
    if (calls.length === 0) return;
    await noteWho(JSON.stringify(calls.map((call) => call.input)));

    // The model tells the person why something could not be prepared. Next to a card it does not get to
    // that, and why nothing runs during "Bekijk als" has to be there whatever the model says.
    const waits = calls.some((call) => call.waits);
    const ended = await Promise.allSettled(
      calls.map(async (call) => {
        const { refused } = call;
        if (refused) await finishAction(call.id, "failed", waits || viewingAs ? refused : { content: refused.content });
        else if (!call.waits) await run(call);
      }),
    );
    // Only now is it known what was done.
    for (const end of ended) if (end.status === "rejected") throw end.reason;
    if (!(await appendResults(turn))) return;
  }
  throw new SupplierError("refused", `no answer within ${MAX_STEPS} steps`);
}
