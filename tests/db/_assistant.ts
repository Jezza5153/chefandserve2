/** The assistant switched on, with a stand-in for the language model. */
import { eq } from "drizzle-orm";

import { POST as decideAction } from "@/app/api/ai/actions/[id]/route";
import { POST as officeChat } from "@/app/api/ai/chat/route";
import { DELETE as clearChat, GET as loadChat } from "@/app/api/ai/conversation/route";
import { POST as portalChat } from "@/app/api/ai/portal/chat/route";
import { POST as prepareLine } from "@/app/api/ai/prepared/route";
import { POST as stopAnswer } from "@/app/api/ai/stop/route";
import type { ChatEvent, ChatView } from "@/lib/ai/chat-view";
import { db } from "@/lib/db/client";
import { aiActions } from "@/lib/db/schema";
import { listFacts } from "@/lib/domain/facts";
import { env } from "@/lib/env";

import { fakeClaude, newConversation, says, type Step } from "../../scripts/lib/fake-claude";
import { onFetch } from "../_support/preload";

type Call = {
  model: string;
  messages: { role: string; content: string | null; tool_calls?: { id: string }[]; tool_call_id?: string }[];
  tool_choice?: string;
};
type Answer =
  | string
  | { tools: [name: string, input: object][] }
  | { status: number; error: { code?: string; type?: string; message: string } };

type Test = { after: (fn: () => void) => void };

const before = { ...env };
export function settings(t: Test, values: Partial<typeof env>) {
  Object.assign(env, values);
  t.after(() => {
    for (const name of Object.keys(env)) delete (env as Record<string, unknown>)[name];
    Object.assign(env, before);
  });
}

/** What this person wants remembered for their own questions, the oldest first. */
export const wishes = async (userId: string): Promise<string[]> =>
  (await listFacts({ kind: "preference" }, { userId, rights: new Set() })).map((fact) => fact.statement).reverse();

/** One "Dag." for each question of somebody else, or in a new chat. */
export const greets = (people = 1): Step[] => Array.from({ length: people }, () => [newConversation, says("Dag.")]).flat();

/**
 * Switch the assistant on, with Claude as the supplier. It plays the script, one line per request;
 * at the end of the test all of it has to be used, and no rule of the service may be broken.
 */
export function assistantOn(t: Test, script: Step[] = [], more: Partial<typeof env> = {}) {
  settings(t, { AI_ENABLED: "true", AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test", ...more });
  const claude = fakeClaude(script);
  t.after(onFetch((url, init) => (url.startsWith("https://api.anthropic.com/v1/messages") ? claude.fetch(url, init) : undefined)));
  t.after(() => claude.done());
  return claude;
}

/** The same with OpenAI. The model gives `answers` in turn; the last one stays. Returns what it was asked. */
export function openAiOn(t: Test, answers: Answer[] = ["Dag."], more: Partial<typeof env> = {}): Call[] {
  settings(t, { AI_ENABLED: "true", OPENAI_API_KEY: "sk-test", OPENAI_MODEL: "gpt-5.4", ...more });
  const calls: Call[] = [];
  const stop = onFetch((url, init) => {
    if (!url.startsWith("https://api.openai.com/v1/chat/completions")) return undefined;
    const call = JSON.parse(String(init?.body)) as Call;
    calls.push(call);
    const answer = answers[Math.min(calls.length, answers.length) - 1]!;
    if (typeof answer === "object" && "status" in answer) {
      return Promise.resolve(Response.json({ error: answer.error }, { status: answer.status }));
    }
    const message =
      typeof answer === "string"
        ? { role: "assistant", content: answer }
        : {
            role: "assistant",
            content: null,
            tool_calls: answer.tools.map(([name, input], i) => ({
              id: `call_${i}`,
              type: "function",
              function: { name: name.replace(".", "__"), arguments: JSON.stringify(input) },
            })),
          };
    return Promise.resolve(
      Response.json({ model: call.model, choices: [{ message }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }),
    );
  });
  t.after(stop);
  return calls;
}

const post = (body: unknown) =>
  new Request("https://app.test.invalid/api/ai", { method: "POST", body: JSON.stringify(body) });

type Reply = { status: number } & Partial<ChatView> & { error?: string };
/** Everything the server says on the way, up to the end of the answer. */
async function events(res: Response): Promise<ChatEvent[]> {
  const lines = (await res.text()).split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line) as ChatEvent);
}
/** Where the screen ends up: a refusal, or the last chat of the answer with what went wrong. */
const read = async (res: Response): Promise<Reply> => {
  if (!res.headers.get("Content-Type")?.startsWith("application/x-ndjson")) return { status: res.status, ...((await res.json()) as object) };
  const all = await events(res);
  const failed = all.findLast((event) => event.type === "error");
  const { chat } = all.findLast((event) => event.type === "chat")!;
  return { status: failed?.status ?? res.status, ...chat, ...(failed && { error: failed.error }) };
};

/** Send exactly this body to the chat of the office, or of the portals. */
export const send = async (body: unknown) => read(await officeChat(post(body)));
export const sendPortal = async (body: unknown) => read(await portalChat(post(body)));
/** Click on a line of "Klaar voor jou". */
export const prepare = async (key: string) => read(await prepareLine(post({ key })));
/** What the chat shows when somebody opens it. */
export const open = async () => read(await loadChat());
/** Click on a card as it stands, with the second yes where it asks twice. With a `version`: as it stood on the screen of this person. */
export const decide = async (id: string, decision: string, version?: string, leaveOut?: number[]) =>
  read(await onCard(id, decision === "cancel" ? { decision } : { decision, version: version ?? (await versionOf(id)), sure: true, leaveOut }));
/** Click on "Ongedaan maken". */
export const undo = async (id: string) => read(await onCard(id, { decision: "undo" }));
/** Change the text on a card. */
export const change = async (id: string, draft: { text: string; subject?: string }, version?: string) =>
  read(await onCard(id, { decision: "change", version: version ?? (await versionOf(id)), ...draft }));
const onCard = (id: string, body: unknown) => decideAction(post(body), { params: Promise.resolve({ id }) });

/**
 * The app as the browser reaches it, for the signed-in person. An answer is read while it is made,
 * and `init.signal` ends the reading, not the work, like a connection does.
 */
export async function app(url: string, init: RequestInit = {}): Promise<Response> {
  const request = new Request(`https://app.test.invalid${url}`, { ...init, signal: null });
  const res = await route(url, request);
  if (!res.body || !init.signal) return res;
  return new Response(res.body.pipeThrough(new TransformStream(), { signal: init.signal }), res);
}
function route(url: string, request: Request): Promise<Response> {
  const [, id] = /^\/api\/ai\/actions\/(.+)$/.exec(url) ?? [];
  if (id) return decideAction(request, { params: Promise.resolve({ id }) });
  switch (`${request.method} ${url}`) {
    case "GET /api/ai/conversation":
      return loadChat();
    case "DELETE /api/ai/conversation":
      return clearChat();
    case "POST /api/ai/chat":
      return officeChat(request);
    case "POST /api/ai/portal/chat":
      return portalChat(request);
    case "POST /api/ai/prepared":
      return prepareLine(request);
    case "POST /api/ai/stop":
      return stopAnswer();
  }
  throw new Error(`No such address: ${request.method} ${url}`);
}

async function versionOf(id: string): Promise<string> {
  const [row] = /^[\da-f-]{36}$/.test(id) ? await db.select({ version: aiActions.fingerprint }).from(aiActions).where(eq(aiActions.id, id)) : [];
  return row?.version ?? "none";
}
