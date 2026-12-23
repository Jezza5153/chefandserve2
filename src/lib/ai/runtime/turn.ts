/**
 * One question to the assistant, for all four groups. A browser only sends what somebody typed,
 * in which chat, and the page they are on. Who is asking, what was said before and what may be
 * done comes from the server.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { MAX_QUESTION_CHARS, type ChatView } from "@/lib/ai/chat-view";
import { aiEnabled, aiProvider, audienceOf, hasAssistant, type Audience } from "@/lib/ai/config";
import { aiReady } from "@/lib/ai/read-model/assistant-ready";
import { resolveAiActor, resolveChefActor, resolveClientActor } from "@/lib/ai/runtime/actor";
import { NotReadyError, think, type Work } from "@/lib/ai/runtime/agent";
import { streamed, type Say } from "@/lib/ai/runtime/chat-stream";
import { createBrain } from "@/lib/ai/runtime/provider";
import type { WireMessage } from "@/lib/ai/runtime/step";
import {
  appendResults,
  ask,
  continueTurn,
  noteSubjects,
  releaseTurn,
  startTurn,
  threadView,
  TurnLostError,
  undoneSince,
  UNSURE,
  wire,
  type ActionView,
  type Handover,
  type Owner,
  type UndoView,
} from "@/lib/ai/runtime/store";
import { subjectsIn } from "@/lib/ai/runtime/subjects";
import { SUPPLIER_ERROR_TEXT, SupplierError } from "@/lib/ai/runtime/supplier-error";
import { frozenFor, registryFor } from "@/lib/ai/runtime/system-prompt";
import { timeContextBlock } from "@/lib/ai/runtime/time-context";
import { auth } from "@/lib/auth";
import { consentMissing } from "@/lib/consent";
import { listFacts } from "@/lib/domain/facts";
import { isImpersonating } from "@/lib/domain/impersonation";
import { formatDutchDay } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { computeEffectivePermissionSet } from "@/lib/permissions";
import { checkRateLimit } from "@/lib/rate-limit";

const Question = z
  .object({
    conversationId: z.string().uuid().nullish(),
    text: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
    path: z.string().max(500).optional(),
  })
  .strict();

export const chatError = (status: number, error: string) => NextResponse.json({ error }, { status });
export const NO_ACCESS = "Je hebt geen toegang tot de assistent.";
const CHAT_GONE = "Dit gesprek bestaat niet meer. Stel je vraag opnieuw.";
export const STILL_BUSY = "De assistent is nog bezig met het vorige antwoord. Probeer het zo opnieuw.";

/**
 * `since`: when this request began. The time for an answer counts from there. `viewingAs`: this person
 * uses "Bekijk als". The chat stays their own, and nothing is carried out from it.
 */
type Visitor = Owner & { name: string | null; since: number; viewingAs: boolean };

/** Who is asking and which chat is theirs, from the login alone. A `Response` is a refusal. */
export async function identify(): Promise<Visitor | Response> {
  const since = Date.now();
  const user = (await auth())?.user;
  if (!user?.id) return chatError(401, "Je bent uitgelogd. Log opnieuw in.");
  const surface = audienceOf(user);
  if (!surface) return chatError(403, NO_ACCESS);
  if (await consentMissing(user)) return chatError(403, "Ga eerst akkoord op de pagina Privacy.");
  // Asked here and not later: while an answer is on its way the cookies may be out of reach.
  return { userId: user.id, surface, name: user.name ?? null, since, viewingAs: await isImpersonating() };
}

/* ----- what the screen shows ----------------------------------------------- */

/** Everything a yes needs, without a model: with this off a card can only be cancelled. */
export const canApprove = (): boolean => aiEnabled() && Boolean(env.AI_CONFIRM_SECRET);

/** What came of a card that no longer waits. */
function afterwards({ status, card, outcome }: ActionView): string {
  if (status === "cancelled") return `Geannuleerd: ${card.title}. Er is niets uitgevoerd.`;
  if (status === "expired") return `Verlopen: ${card.title}. Er is niets uitgevoerd.`;
  return status === "unknown" ? `${card.title}: ${UNSURE}` : (outcome ?? card.title);
}

type Line = ChatView["messages"][number] & { seq: number };

/** The number is there to put things in order and never leaves the server. */
function withoutSeq<T extends { seq: number }>(item: T): Omit<T, "seq"> {
  const copy: Omit<T, "seq"> & { seq?: number } = { ...item };
  delete copy.seq;
  return copy;
}

/**
 * The chat as it stands on the server: what was said, and between it what was done. The chefs that were
 * found for a shift come with a button that proposes them at once, and what was done with one that puts
 * it back: neither of them during "Bekijk als".
 */
export async function chatView(who: Visitor): Promise<ChatView> {
  const [thread, state] = await Promise.all([threadView(who), aiReady()]);
  const { threadId, messages, actions, notes = [], before = [], answering = false, earlier } = thread;
  const open = actions.filter((a) => a.status === "pending" || a.status === "running");
  const spoken = new Set(messages.map((m) => m.seq));
  const silent = [...new Set(open.map((a) => a.seq))].filter((seq) => !spoken.has(seq));
  const line = (seq: number, content: string): Line => ({ seq, role: "assistant", content });
  const canUndo = (id: string, undo: UndoView | null) => (undo && !(who.viewingAs && undo.said === null) ? { undo: { id, ...undo } } : {});
  // Once something else was asked, the rest of an old card is not what they are working on any more.
  const lastQuestion = messages.findLast((m) => m.role === "user")?.seq ?? -1;
  const goesOn = open.length === 0 && !who.viewingAs;
  const all: Line[] = [
    ...messages.map(({ seq, role, text, shortlist }) => ({ seq, role, content: text, shortlist: who.viewingAs ? undefined : shortlist })),
    ...notes.map(({ id, seq, text, undo }) => ({ ...line(seq, text), ...canUndo(id, undo) })),
    ...actions
      .filter((a) => !open.includes(a))
      .map((a) => ({
        ...line(a.seq, afterwards(a)),
        ...canUndo(a.id, a.undo),
        ...(a.rest && goesOn && a.seq > lastQuestion && { rest: a.rest }),
      })),
    ...silent.map((seq) => {
      const titles = open.filter((a) => a.seq === seq).map((a) => a.card.title);
      return line(seq, `Klaargezet: ${titles.join(", ")}. Kijk het na en keur het goed of annuleer het.`);
    }),
  ].sort((a, b) => a.seq - b.seq);
  return {
    conversationId: threadId,
    messages: all.map(withoutSeq),
    actions: open.map(withoutSeq),
    before: who.viewingAs ? [] : before.flatMap(({ id, text, undo }) => (undo ? [{ text, undo: { id, ...undo } }] : [])),
    answering,
    earlier: earlier ? `Dit is een nieuw gesprek. Het gesprek van ${formatDutchDay(earlier)} zie je hier niet meer.` : null,
    notice: state.ready ? null : state.message,
    approving: canApprove(),
  };
}

/* ----- what goes along with a question ------------------------------------- */

const ROLE: Record<Audience, string> = { owner: "eigenaar", planner: "planner", chef: "chef", client: "klant" };
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Which page the question is about. The path comes from the browser, so only a clean /admin path
 * counts. The page of one chef, client or shift already has its id in the path.
 */
function pageLine(path: string | undefined): string[] {
  if (!path || !/^\/admin[\w/.[\]-]*$/.test(path)) return [];
  const page = path.slice(0, 200);
  const [, kind, id] = page.match(/^\/admin\/business\/(chefs|clients|shifts)\/([\w-]{6,})(?:\/|$)/) ?? [];
  const about = { chefs: "één chef, met chefId", clients: "één klant, met clientId", shifts: "één dienst, met shiftId" }[kind ?? ""];
  return [`Open pagina: ${page}${about ? `. Die gaat over ${about} ${id}` : ""}.`];
}

/** A thread that goes on from another one gets to hear what that was about: ids, names and outcomes. */
function handoverLines(handover: Handover | null): string[] {
  if (!handover) return [];
  const { subjects, actions } = handover;
  return [
    ...(subjects.length ? ["Het vorige gesprek ging over:"] : []),
    ...subjects.slice(0, 20).map(({ kind, id, name }) => `- ${kind}Id ${id}: ${oneLine(name)}`),
    ...(actions.length ? ["Acties in het vorige gesprek:"] : []),
    ...actions.slice(-20).map(({ card, outcome, undo }) => `- ${oneLine(`${card.title}: ${outcome ?? UNSURE} ${undo?.said ?? ""}`)}`),
  ];
}

/** Only what this person wants for their own questions. What the office agreed comes with the tools that need it. */
async function wishesOf({ userId, viewingAs }: Visitor): Promise<string[]> {
  if (viewingAs) return [];
  const wishes = await listFacts({ kind: "preference" }, { userId, rights: new Set() });
  return wishes.reverse().map((fact) => `- ${oneLine(fact.statement)}`);
}

const REMEMBERED = "\nOnthouden:\n";
const NOTHING = "- niets";
/** The notes as they were last told in this chat. */
const toldBefore = (messages: WireMessage[]): string =>
  messages
    .filter((m) => m.role === "user")
    .map((m) => String(m.content.at(-2)?.text ?? ""))
    .findLast((about) => about.includes(REMEMBERED))
    ?.split(REMEMBERED)[1] ?? NOTHING;

/** What was put back with the button. The chat still says that it was done, so the model has to hear it. */
const undoneLines = (undone: string[]) => (undone.length ? [`Sinds je vorige antwoord is ongedaan gemaakt: ${undone.map(oneLine).join("; ")}.`] : []);

/** Our own text in front of what the person typed. The notes go along again only when they changed. */
export async function aboutBlock(who: Visitor, path: string | undefined, turn: Started): Promise<string> {
  const { surface, name } = who;
  const { handover } = turn;
  const lines = [
    "Door het systeem toegevoegd.",
    `Je praat met ${name ? `${oneLine(name)}, ` : ""}${ROLE[surface]}. ${timeContextBlock()}`,
  ];
  // The tools of a portal find everything from the login, and the names of others are not for there.
  if (surface === "chef" || surface === "client") return lines.join("\n");
  const [wishes, undone] = await Promise.all([wishesOf(who), undoneSince(who)]);
  const notes = wishes.join("\n") || NOTHING;
  const changed = notes !== toldBefore(await wire(turn));
  return [...lines, ...pageLine(path), ...handoverLines(handover), ...undoneLines(undone)].join("\n") + (changed ? REMEMBERED + notes : "");
}

/* ----- answering ----------------------------------------------------------- */

/** With whose rights the tools run, and which tools there are. Null: a portal login without a profile. */
export async function toolsFor({ userId, surface }: Owner): Promise<Pick<Work, "actor" | "registry"> | null> {
  const [actor, plannerRights] = await Promise.all([
    surface === "chef" ? resolveChefActor(userId) : surface === "client" ? resolveClientActor(userId) : resolveAiActor(userId),
    surface === "planner" ? computeEffectivePermissionSet("", ["planner"]) : new Set<string>(),
  ]);
  return actor && { actor, registry: registryFor(surface, plannerRights) };
}

async function workFor(who: Visitor, newQuestion: boolean): Promise<Work | null> {
  const { surface, since, viewingAs } = who;
  const tools = await toolsFor(who);
  const inPortal = surface === "chef" || surface === "client";
  return tools && { ...tools, brain: createBrain({ newQuestion }), job: inPortal ? "portal" : "office", since, viewingAs };
}

const failureOf = (err: unknown): { status: number; error: string } => {
  if (err instanceof TurnLostError) return { status: 404, error: CHAT_GONE };
  if (err instanceof NotReadyError) return { status: 503, error: err.message };
  if (err instanceof SupplierError) return { status: 502, error: SUPPLIER_ERROR_TEXT[err.kind] };
  console.error("[ai] question failed:", err instanceof Error ? err.message : err);
  return { status: 500, error: "Er ging iets mis. Stel je vraag opnieuw, of probeer het later." };
};

/** What the loop tells on the way, for the screen. */
const onScreen = (say: Say): Pick<Work, "onDoing" | "onText" | "onReset"> => ({
  onDoing: (text) => say({ type: "doing", text }),
  onText: (text) => say({ type: "text", text }),
  onReset: () => say({ type: "reset" }),
});

type Asked = { text: string; path: string | undefined };
type Started = NonNullable<Awaited<ReturnType<typeof startTurn>>>;

/** Put the question in the chat and answer it, until there is an answer or a card. */
async function answer(who: Visitor, work: Work, turn: Started, { text, path }: Asked, say: Say): Promise<void> {
  try {
    await noteSubjects(turn.threadId, await subjectsIn(`${path ?? ""} ${text}`));
    await ask(turn, { about: await aboutBlock(who, path, turn), text });
    say({ type: "chat", chat: await chatView(who) });
    await think(turn, { ...work, ...onScreen(say) });
  } finally {
    await releaseTurn(turn);
  }
}

/** Answer one question. `allowed` is who may use this address at all; AI_AUDIENCE decides the rest. */
export async function answerQuestion(req: Request, allowed: readonly Audience[]): Promise<Response> {
  const who = await identify();
  if (who instanceof Response) return who;
  if (!allowed.includes(who.surface) || !hasAssistant(who.surface)) return chatError(403, NO_ACCESS);

  // When the limiter itself does not work, the question goes through.
  const limit = await checkRateLimit("ai_chat_user", who.userId).catch(() => null);
  if (limit && !limit.ok) {
    return NextResponse.json(
      { error: `Dat waren veel vragen achter elkaar. Probeer het over ${limit.retryAfterSec} seconden opnieuw.` },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  const question = Question.safeParse(await req.json().catch(() => null));
  if (!question.success) {
    return chatError(400, `Typ een vraag van hoogstens ${MAX_QUESTION_CHARS} tekens.`);
  }
  const { conversationId, text, path } = question.data;

  const state = await aiReady();
  if (!state.ready) return chatError(503, state.message);
  if (conversationId && conversationId !== (await threadView(who)).threadId) return chatError(404, CHAT_GONE);

  try {
    const work = await workFor(who, true);
    if (!work) {
      const profile = who.surface === "chef" ? "chefprofiel" : "klantprofiel";
      return chatError(403, `Er is nog geen ${profile} aan je account gekoppeld. Neem contact op met kantoor.`);
    }
    const start = () => startTurn(who, { provider: aiProvider()!, frozen: frozenFor(who.surface, work.registry) });
    const turn = await start();
    if (!turn) return chatError(409, STILL_BUSY);

    return streamed(async (say) => {
      const failed = await answer(who, work, turn, { text, path }, say)
        .catch(async (err: unknown) => {
          if (!(err instanceof SupplierError && err.kind === "other_conversation")) throw err;
          // The old chat is not taken back and is closed now: the same question once more, in a new one.
          const again = await start();
          if (!again) throw err;
          await answer(who, work, again, { text, path }, say);
        })
        .then(() => null, failureOf);
      const chat = await chatView(who);
      // Stopped, and not cleared: the chat says so itself.
      const stopped = failed?.status === 404 && chat.conversationId !== null;
      if (failed && !stopped) say({ type: "error", ...failed });
      say({ type: "chat", chat });
    });
  } catch (err) {
    const { status, error } = failureOf(err);
    return chatError(status, error);
  }
}

/**
 * After a decision about a card. When nothing of that answer waits any more, the assistant hears
 * what came of it and goes on. When it cannot run now, it hears that with the next question.
 */
async function goOn(who: Visitor, say: Say): Promise<void> {
  if (!hasAssistant(who.surface) || !(await aiReady()).ready) return;
  const turn = await continueTurn(who);
  if (!turn) return;
  try {
    const work = await workFor(who, false);
    if (!work || !(await appendResults(turn))) return;
    say({ type: "chat", chat: await chatView(who) });
    await think(turn, { ...work, ...onScreen(say), done: true });
  } finally {
    await releaseTurn(turn);
  }
}

/**
 * The answer to a decision. `carryOut` is what was approved: it can take a while, so the screen hears
 * that first. What was carried out or cancelled stands, whatever happens next.
 */
export function afterDecision(who: Visitor, carryOut?: () => Promise<void>): Response {
  return streamed(async (say) => {
    try {
      if (carryOut) {
        say({ type: "doing", text: "Voert het uit" });
        await carryOut();
      }
      await goOn(who, say);
    } catch (err) {
      // Not after a stop, or when the chat was cleared.
      if (!(err instanceof TurnLostError)) {
        console.error("[ai] going on after a decision failed:", err instanceof Error ? err.message : err);
      }
    }
    say({ type: "chat", chat: await chatView(who) });
  });
}
