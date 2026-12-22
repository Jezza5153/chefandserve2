/** The assistant switched on, with a stand-in for the language model. */
import { POST as decideAction } from "@/app/api/ai/actions/[id]/route";
import { POST as officeChat } from "@/app/api/ai/chat/route";
import { GET as loadChat } from "@/app/api/ai/conversation/route";
import { POST as portalChat } from "@/app/api/ai/portal/chat/route";
import type { ChatView } from "@/lib/ai/chat-view";
import { env } from "@/lib/env";

import { onFetch } from "../_support/preload";

type Call = { model: string; messages: { role: string; content: string | null }[] };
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

/** Switch the assistant on. The model gives `answers` in turn; the last one stays. Returns what it was asked. */
export function assistantOn(t: Test, answers: Answer[] = ["Dag."], more: Partial<typeof env> = {}): Call[] {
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
const read = async (res: Response): Promise<Reply> => ({ status: res.status, ...((await res.json()) as object) });

/** Send exactly this body to the chat of the office, or of the portals. */
export const send = async (body: unknown) => read(await officeChat(post(body)));
export const sendPortal = async (body: unknown) => read(await portalChat(post(body)));
/** What the chat shows when somebody opens it. */
export const open = async () => read(await loadChat());
export const decide = async (id: string, decision: string) =>
  read(await decideAction(post({ decision }), { params: Promise.resolve({ id }) }));
