/**
 * One question to the assistant, for all four groups. A browser only sends what somebody typed,
 * in which chat, and the page they are on. Who is asking, what was said before and what may be
 * done comes from the server.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { MAX_QUESTION_CHARS, type ChatView } from "@/lib/ai/chat-view";
import { aiConfirmSecret, audienceOf, hasAssistant, type Audience } from "@/lib/ai/config";
import { appendMessages, loadConversation, toModelMessages, type StoredMsg } from "@/lib/ai/conversation";
import { aiReady } from "@/lib/ai/read-model/assistant-ready";
import { ownerMemoryPromptBlock } from "@/lib/ai/read-model/owner-memory";
import { jsonForBrain, type AgentOutcome } from "@/lib/ai/runtime/agent";
import { runChefAssistant, runClientAssistant, runOwnerAssistant } from "@/lib/ai/runtime/assistant";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/ai/runtime/openai-brain";
import { CHEF_SYSTEM_PROMPT, CLIENT_SYSTEM_PROMPT } from "@/lib/ai/runtime/portal-prompts";
import { createBrain } from "@/lib/ai/runtime/provider";
import { SUPPLIER_ERROR_TEXT, SupplierError } from "@/lib/ai/runtime/supplier-error";
import { timeContextBlock } from "@/lib/ai/runtime/time-context";
import type { ToolResult } from "@/lib/ai/types";
import { addWaitingAction, cancelOpenActions, openActions } from "@/lib/ai/waiting-actions";
import { auth } from "@/lib/auth";
import { consentMissing } from "@/lib/consent";
import { env } from "@/lib/env";
import { checkRateLimit } from "@/lib/rate-limit";
import { buildShortlistEnvelope } from "@/lib/shortlist-envelope";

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

/** Who is asking and which chat is theirs, from the login alone. A `Response` is a refusal. */
export async function identify(): Promise<{ userId: string; audience: Audience } | Response> {
  const user = (await auth())?.user;
  if (!user?.id) return chatError(401, "Je bent uitgelogd. Log opnieuw in.");
  const audience = audienceOf(user);
  if (!audience) return chatError(403, NO_ACCESS);
  if (await consentMissing(user)) return chatError(403, "Ga eerst akkoord op de pagina Privacy.");
  return { userId: user.id, audience };
}

/** The chat as it stands on the server. */
export async function chatView(userId: string, surface: Audience): Promise<ChatView> {
  const [{ id, messages }, actions, state] = await Promise.all([
    loadConversation(userId, surface),
    openActions(userId, surface),
    aiReady(),
  ]);
  return {
    conversationId: id,
    messages: messages.map(({ role, content, shortlist }) => ({ role, content, shortlist })),
    actions,
    notice: state.ready ? null : state.message,
  };
}

/** For the model: the action with its ids and what came of it, so the next question can build on it. */
export function actionMemo(what: string, tool: string, input: unknown, result?: ToolResult): string {
  const head = `(systeem) ${what}: ${tool}(${JSON.stringify(input).slice(0, 4000)}).`;
  if (result?.status !== "ok") return head;
  const json = jsonForBrain(result.data);
  return json ? `${head} Resultaatdata (JSON): ${json}` : head;
}

/**
 * Which page the question is about. The path comes from the browser, so only a clean /admin path
 * counts. The page of one chef, client or shift already has its id in the path.
 */
function pageContext(path: string | undefined): string {
  if (!path || !/^\/admin[\w/.[\]-]*$/.test(path)) return "";
  const page = path.slice(0, 200);
  const block = `\n\nContext: Maarten kijkt nu naar de pagina "${page}". Verwijst hij naar "deze/dit/hier" zonder verdere details, gebruik dan deze pagina als context. Haal de bijbehorende gegevens altijd via een tool op.`;
  const entity = page.match(/^\/admin\/business\/(chefs|clients|shifts)\/([\w-]{6,})(?:\/|$)/);
  if (!entity) return block;
  const { noun, idName, tools } = {
    chefs: { noun: "chef", idName: "chefId", tools: "chefs.work_summary · chefs.feedback · chefs.trends · chefs.history_at_client · email.send_to_chef" },
    clients: { noun: "klant", idName: "clientId", tools: "clients.history · clients.health · email.send_to_client" },
    shifts: { noun: "dienst", idName: "shiftId", tools: "shifts.detail · shifts.margin · shifts.suggest_chefs" },
  }[entity[1] as "chefs" | "clients" | "shifts"];
  return `${block}\n\nDe pagina gaat over één ${noun} met ${idName} "${entity[2]}". Verwijst Maarten naar "deze ${noun}"/"hier"/"hem"/"haar"/"dit", gebruik dan dit ${idName} DIRECT bij de bijbehorende tools (bijv. ${tools}) — zoek de ${noun} NIET eerst op met een naam, je hebt het id al.`;
}

const PLANNER_CONTEXT =
  "\n\nJe praat met een PLANNER (geen eigenaar): focus op diensten vullen, voorstellen en bevestigen. Financiële informatie, klantwaarde en uren-goedkeuring horen niet bij deze rol — verwijs daarvoor naar Maarten.";

async function think(
  userId: string,
  audience: Audience,
  history: StoredMsg[],
  path: string | undefined,
): Promise<AgentOutcome | null> {
  const run = { userId, channel: "dashboard" as const, messages: toModelMessages(history), confirmSecret: aiConfirmSecret() };
  // What changes per question goes behind the chat, so the start stays the same and is cheaper.
  const time = timeContextBlock();
  if (audience === "chef" || audience === "client") {
    const portal = {
      ...run,
      systemContext: time.trim(),
      brain: createBrain({ job: "portal", systemPrompt: audience === "chef" ? CHEF_SYSTEM_PROMPT : CLIENT_SYSTEM_PROMPT }),
    };
    return audience === "chef" ? runChefAssistant(portal) : runClientAssistant(portal);
  }
  const memory = await ownerMemoryPromptBlock(userId);
  return runOwnerAssistant({
    ...run,
    systemContext: `${time}${audience === "planner" ? PLANNER_CONTEXT : ""}${pageContext(path)}${memory}`.trim(),
    brain: createBrain({ job: "office", systemPrompt: DEFAULT_SYSTEM_PROMPT, cacheKey: `${audience}:${userId}` }),
  });
}

/** What the assistant says, after its actions are put ready for approval. */
async function answer(userId: string, audience: Audience, outcome: AgentOutcome | null): Promise<StoredMsg> {
  if (!outcome) {
    const profile = audience === "chef" ? "chefprofiel" : "klantprofiel";
    return {
      role: "assistant",
      content: `Er is nog geen ${profile} aan je account gekoppeld. Neem contact op met kantoor.`,
    };
  }
  if (outcome.kind === "final") {
    const shortlist = env.AI_SHORTLIST_ACTIONS_ENABLED === "true" ? buildShortlistEnvelope(outcome.steps) : null;
    return {
      role: "assistant",
      content: outcome.text.trim() || "Hier heb ik geen antwoord op. Stel je vraag op een andere manier.",
      ...(shortlist ? { shortlist } : {}),
    };
  }
  for (const action of outcome.actions) await addWaitingAction(userId, { surface: audience, ...action });
  const ready = `Klaargezet: ${outcome.actions.map((a) => a.card.title).join(", ")}. Kijk het na en keur het goed of annuleer het.`;
  return {
    role: "assistant",
    content: [...outcome.done, ready, ...outcome.refused.map((reason) => `Niet klaargezet: ${reason}`)].join("\n"),
    memo: outcome.actions.map((a) => actionMemo("Wacht op goedkeuring", a.tool, a.input)).join("\n"),
  };
}

/** Answer one question. `allowed` is who may use this address at all; AI_AUDIENCE decides the rest. */
export async function answerQuestion(req: Request, allowed: readonly Audience[]): Promise<Response> {
  const who = await identify();
  if (who instanceof Response) return who;
  const { userId, audience } = who;
  if (!allowed.includes(audience) || !hasAssistant(audience)) return chatError(403, NO_ACCESS);

  // When the limiter itself does not work, the question goes through.
  const limit = await checkRateLimit("ai_chat_user", userId).catch(() => null);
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

  const said = { userId, surface: audience };
  let chat = await loadConversation(userId, audience);
  if (conversationId && conversationId !== chat.id) return chatError(404, CHAT_GONE);

  // Asking something else is a no to what was waiting.
  const dropped = await cancelOpenActions(userId, audience);
  if (dropped.length > 0) {
    const messages = dropped.map((card): StoredMsg => ({ role: "assistant", content: `Niet uitgevoerd: ${card.title}.` }));
    chat = (await appendMessages({ ...said, messages }))!;
  }

  // A question is kept together with its answer. Without an answer the browser still has it.
  const asked: StoredMsg = { role: "user", content: text };
  try {
    const outcome = await think(userId, audience, [...chat.messages, asked], path);
    const answered = await answer(userId, audience, outcome);
    // Cleared in another tab in the meantime: then it stays empty.
    if (!(await appendMessages({ ...said, conversationId: chat.id, messages: [asked, answered] }))) {
      await cancelOpenActions(userId, audience);
      return chatError(404, CHAT_GONE);
    }
  } catch (err) {
    if (err instanceof SupplierError) return chatError(502, SUPPLIER_ERROR_TEXT[err.kind]);
    console.error("[ai] question failed:", err instanceof Error ? err.message : err);
    return chatError(500, "Er ging iets mis. Stel je vraag opnieuw, of probeer het later.");
  }
  return NextResponse.json(await chatView(userId, audience));
}
