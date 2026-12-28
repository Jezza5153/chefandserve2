/**
 * Whether a request goes on where the previous one of the same conversation stopped: the same
 * system prompt and tools, the same earlier messages, and Claude's answer back as it was given.
 * Used by ./fake-claude.
 *
 * This asks more than the service does. The service only notices a change in front of a thinking
 * block, and lets an app leave out old thinking. For us each of those is a mistake.
 */
import { isDeepStrictEqual } from "node:util";

import { blocksOf, refuse, toolReferences, type Block, type Message, type RequestBody } from "./fake-claude-rules";

/** The last request that got an answer, with that answer. */
export type Exchange = {
  body: RequestBody;
  /** What Claude said, without a tool call that was cut off. */
  given: Block[];
  stop: string;
};

const PREFIX = "build-with-claude/preserved-thinking/prefix-checks";
const DISCARD = "build-with-claude/structured-outputs/output-that-never-matches";
const SEND_BACK = "build-with-claude/refusals-and-fallback/server-side-fallback/responses";
const CUT_OFF = "build-with-claude/handling-stop-reasons";

/** Breakpoints may move and the order of keys may change. Neither counts as a change. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, v]) => (key === "cache_control" || v === undefined ? [] : [[key, plain(v)]])),
  );
}
const same = (a: unknown, b: unknown) => isDeepStrictEqual(plain(a), plain(b));
/** The first place where two lists differ, or -1. */
function difference(a: unknown[], b: unknown[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (!same(a[i], b[i])) return i;
  return -1;
}

/** The last message is Claude's own only when Claude paused and now goes on. */
export function checkEnding(last: Exchange | null, body: RequestBody): void {
  const { messages } = body;
  const final = messages.at(-1);
  const goesOn = last?.stop === "pause_turn" && messages.length === last.body.messages.length + 1;
  if (!final || (final.role === "assistant" && !goesOn)) {
    refuse(
      `messages.${Math.max(messages.length - 1, 0)}`,
      "This model does not support assistant message prefill. The conversation must end with a user message.",
      "api/errors",
    );
  }
}

export function checkContinues(last: Exchange, body: RequestBody): void {
  if (difference(blocksOf(last.body.system), blocksOf(body.system)) >= 0) {
    refuse("system", "is not the same as in the previous request of this conversation", PREFIX);
  }

  // A deferred tool counts from the moment that a search has found it.
  const found = toolReferences([last.body.messages, last.given]);
  const loaded = ({ tools = [] }: RequestBody) => tools.filter((t) => !t.defer_loading || found.has(t.name ?? ""));
  const [toolsThen, toolsNow] = [loaded(last.body), loaded(body)];
  const tool = difference(toolsThen, toolsNow);
  if (tool >= 0) {
    const name = (toolsNow[tool] ?? toolsThen[tool])!.name;
    refuse(`tools (${name})`, "are not the same as in the previous request of this conversation", PREFIX);
  }

  last.body.messages.forEach((then, i) => {
    const now = body.messages[i];
    if (!now) refuse(`messages.${i}`, "was in the previous request and is gone", PREFIX);
    if (!same({ ...then, content: null }, { ...now, content: null })) {
      refuse(`messages.${i}`, "is not the same as in the previous request", PREFIX);
    }
    const block = difference(blocksOf(then.content), blocksOf(now.content));
    if (block >= 0) refuse(`messages.${i}.content.${block}`, "is not the same as in the previous request", PREFIX);
  });

  const next = last.body.messages.length;
  checkAnswer(last, body.messages[next], `messages.${next}`);
}

function checkAnswer({ given, stop }: Exchange, next: Message | undefined, at: string) {
  const answer = next?.role === "assistant" ? blocksOf(next.content) : null;
  const isGiven = (block: Block) => given.some((g) => same(g, block));
  const isOwnLine = (block: Block) => block.type === "text" && !isGiven(block);

  if (stop === "schema_enforcement_failed") {
    if (answer && !answer.every(isOwnLine)) {
      refuse(at, "an answer that stopped with schema_enforcement_failed is thrown away, not sent back", DISCARD);
    }
    return;
  }

  const whole = sendBack(given);
  // The app may leave a broken answer out, or keep it with or without its calls, and end with a line of its own.
  const broken = ["max_tokens", "model_context_window_exceeded", "refusal"].includes(stop);
  const back = broken ? (answer ?? []).slice(0, (answer ?? []).findLastIndex((b) => !isOwnLine(b)) + 1) : answer;
  if (broken ? back?.length === 0 : given.length === 0) return;
  if (!back) refuse(at, "Claude's previous answer belongs here, as it was given", PREFIX);

  const allowed = broken ? [whole, whole.filter((b) => b.type !== "tool_use")] : [whole];
  const places = allowed.map((blocks) => difference(blocks, back));
  if (places.includes(-1)) return;
  // Of the answers that are allowed, the one that goes along the longest shows where it goes wrong.
  const i = Math.max(...places);
  const nearest = allowed[places.indexOf(i)]!;
  const place = `${at}.content.${i}`;
  const block = back[i];
  if (broken && block?.type === "tool_use" && !isGiven(block)) {
    refuse(place, "a call that was cut off is not run and stays out of the next request", CUT_OFF);
  }
  if (given.some((g) => !nearest.includes(g) && same(g, block))) {
    refuse(place, "this block stays out of the next request", SEND_BACK);
  }
  const what = nearest[i]?.type ?? "nothing";
  refuse(place, `Claude gave ${what} here. It comes back unchanged and in its place`, PREFIX);
}

/** What goes back of an answer that another model finished: see "Send the turn back". */
function sendBack(given: Block[]): Block[] {
  const handover = given.findLastIndex((b) => b.type === "fallback");
  const results = given.map((b) => b.tool_use_id);
  return given.filter((b, i) => {
    if (i >= handover) return true;
    if (b.type === "server_tool_use") return results.includes(b.id);
    return !["tool_use", "thinking", "redacted_thinking", "connector_text"].includes(b.type);
  });
}
