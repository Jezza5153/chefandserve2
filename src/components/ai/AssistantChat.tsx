"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { ActionCardView } from "@/components/ai/ActionCardView";
import { MAX_QUESTION_CHARS, type ChatView } from "@/lib/ai/chat-view";

// Per-(shift,chef) state of a "Stel voor" click.
type ActionState = { state: "busy" | "done" | "err"; message?: string };

const CHAT = "/api/ai/conversation";
const NO_CONNECTION = "Er is geen verbinding. Probeer het zo opnieuw.";
const EMPTY: ChatView = { conversationId: null, messages: [], actions: [], notice: null };

/**
 * The chat with the assistant, on /admin/assistant (`variant="page"`) and in the floating
 * AssistantWidget (`variant="widget"`, a compact flex-column that scrolls internally).
 *
 * The server keeps the chat; this shows what the server answers and stores nothing in the
 * browser, so the next person on this computer finds nothing.
 */
export function AssistantChat({
  variant = "page",
  endpoint = "/api/ai/chat",
  placeholder = "Stel een vraag, bijvoorbeeld: “wie heeft z’n uren nog niet goedgekeurd?”",
  question = "",
}: {
  variant?: "page" | "widget";
  /** Chat endpoint — defaults to the owner channel; the portal passes /api/ai/portal/chat. */
  endpoint?: string;
  /** Empty-state hint, tailored per persona. */
  placeholder?: string;
  /** Already typed when the chat opens. */
  question?: string;
}) {
  const [chat, setChat] = useState<ChatView>(EMPTY);
  const [input, setInput] = useState(question);
  /** The question that is being answered. */
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  // 👍/👎 per answer — the learning loop's intake (POST /api/ai/feedback).
  const [rated, setRated] = useState<Record<string, "up" | "down">>({});
  // P5a-2: "Stel voor" click state (one propose per answer, shift and chef).
  const [actioned, setActioned] = useState<Record<string, ActionState>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const msgs = asked ? [...chat.messages, { role: "user" as const, content: asked }] : chat.messages;

  // Quick-ask (wave W2): a page chip dispatches `cs-ai:ask` with the question — prefill the
  // input (NEVER auto-send: the human presses verstuur, consistent with the confirm culture).
  useEffect(() => {
    const onAsk = (e: Event) => {
      const prompt = (e as CustomEvent<{ prompt?: string }>).detail?.prompt;
      if (typeof prompt === "string" && prompt.trim()) setInput(prompt);
    };
    window.addEventListener("cs-ai:ask", onAsk);
    return () => window.removeEventListener("cs-ai:ask", onAsk);
  }, []);

  /** Every answer of the server is the whole chat. Returns the status, 0 without a connection. */
  async function call(url: string, body?: object): Promise<number> {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(
        url,
        body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      );
      const answer = (await res.json()) as ChatView & { error?: string };
      if (res.ok) {
        setChat(answer);
        if (answer.outcome) setNote({ text: answer.outcome, bad: false });
      } else {
        setNote({ text: answer.error ?? NO_CONNECTION, bad: true });
      }
      return res.status;
    } catch {
      setNote({ text: NO_CONNECTION, bad: true });
      return 0;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    // Earlier versions kept the chat in the browser.
    try {
      for (const key of Object.keys(sessionStorage)) if (key.startsWith("ai-chat:")) sessionStorage.removeItem(key);
    } catch {
      // storage is blocked
    }
    void call(CHAT);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keep the newest message in view (matters most in the compact widget)
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [chat, asked, busy]);

  async function clearConversation() {
    const res = await fetch(CHAT, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return setNote({ text: "Het gesprek is niet gewist. Probeer het opnieuw.", bad: true });
    setChat({ ...EMPTY, notice: chat.notice });
    setNote(null);
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setAsked(text);
    setInput("");
    const status = await call(endpoint, { conversationId: chat.conversationId, text, path: pathname });
    setAsked(null);
    if (status === 200) return;
    // Nothing was answered: give the question back, and show the chat as the server has it.
    setInput(text);
    const res = await fetch(CHAT).catch(() => null);
    if (res?.ok) setChat((await res.json()) as ChatView);
  }

  /** P5a-2: "Stel voor" on a shortlist row → the SAME audited propose the fill-drawer uses
   *  (owner channel, behind AI_SHORTLIST_ACTIONS_ENABLED). The deliberate click is the
   *  confirmation; the mutation is idempotent (already_proposed) so a re-click is harmless. */
  async function proposeFromShortlist(rowKey: string, shiftId: string, chefId: string, score: number) {
    const k = rowKey;
    if (actioned[k]?.state === "busy" || actioned[k]?.state === "done") return;
    setActioned((a) => ({ ...a, [k]: { state: "busy" } }));
    try {
      const res = await fetch("/api/ai/shortlist/propose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shiftId, chefId, matchScore: score }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string };
      setActioned((a) => ({
        ...a,
        [k]: { state: data.ok ? "done" : "err", message: data.message ?? (data.ok ? "Voorgesteld." : "Niet gelukt.") },
      }));
    } catch {
      setActioned((a) => ({ ...a, [k]: { state: "err", message: "Verbinding mislukt." } }));
    }
  }

  /** 👍/👎 on assistant message i — optimistic, fire-and-forget (feedback may never block chat). */
  function sendFeedback(i: number, verdict: "up" | "down") {
    const answer = msgs[i]?.content ?? "";
    if (rated[answer]) return;
    setRated((r) => ({ ...r, [answer]: verdict }));
    const question = [...msgs.slice(0, i)].reverse().find((m) => m.role === "user")?.content ?? null;
    void fetch("/api/ai/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verdict, question, answer }),
    }).catch(() => {
      // best-effort — losing one rating is fine, annoying the user is not
    });
  }

  const isWidget = variant === "widget";

  return (
    <div className={isWidget ? "flex h-full flex-col gap-3" : "space-y-3"}>
      {msgs.length > 0 && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={clearConversation}
            disabled={busy}
            className="font-ui text-[10px] uppercase tracking-[0.15em] text-ink-400 transition hover:text-ink-700"
          >
            Gesprek wissen
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        className={`space-y-2 rounded-lg border border-ink-200 bg-white p-4 ${
          isWidget ? "flex-1 overflow-y-auto" : "min-h-[280px]"
        }`}
      >
        {msgs.length === 0 && <p className="text-sm text-ink-400">{placeholder}</p>}
        {msgs.map((m, i) => (
          <div key={`${m.role}-${i}`} className={m.role === "user" ? "text-right" : "text-left"}>
            <span
              className={`inline-block max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-1.5 text-sm ${
                m.role === "user" ? "bg-ink-900 text-white" : "bg-ink-100 text-ink-900"
              }`}
            >
              {m.role === "assistant" ? <RichText text={m.content} /> : m.content}
            </span>
            {m.role === "assistant" ? (
              <div className="mt-0.5 flex items-center gap-1.5">
                {rated[m.content] ? (
                  <span className="font-ui text-[10px] text-ink-400">
                    {rated[m.content] === "up" ? "✓ Bedankt!" : "✓ Bedankt — we kijken ernaar."}
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => sendFeedback(i, "up")}
                      aria-label="Goed antwoord"
                      title="Goed antwoord"
                      className="rounded px-1 text-xs text-ink-300 transition hover:text-emerald-600"
                    >
                      👍
                    </button>
                    <button
                      type="button"
                      onClick={() => sendFeedback(i, "down")}
                      aria-label="Slecht antwoord"
                      title="Slecht antwoord"
                      className="rounded px-1 text-xs text-ink-300 transition hover:text-red-600"
                    >
                      👎
                    </button>
                  </>
                )}
              </div>
            ) : null}
            {/* P5a-2: action shortlist — one row per chef with a "Stel voor" button that runs
                the same audited propose the fill-drawer uses. Owner channel only. */}
            {m.role === "assistant" && m.shortlist && m.shortlist.items.length > 0 ? (
              <div className="mt-1.5 space-y-1.5 text-left">
                {m.shortlist.items.map((it) => {
                  // Key by the answer too, so the same (shift,chef) re-suggested in a
                  // later message gets its own click state instead of inheriting this row's.
                  const k = `${m.shortlist!.shiftId}:${it.chefId}:${m.content}`;
                  const st = actioned[k];
                  return (
                    <div
                      key={it.chefId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <span className="text-sm text-ink-900">{it.chefName}</span>
                        <span className="ml-1.5 rounded-full bg-ink-100 px-1.5 py-0.5 text-[10px] text-ink-600">
                          score {it.score}
                        </span>
                        {it.reason ? <p className="truncate text-[11px] text-ink-500">{it.reason}</p> : null}
                        {it.warning ? <p className="truncate text-[11px] text-amber-700">⚠ {it.warning}</p> : null}
                      </div>
                      {st?.state === "done" ? (
                        <span className="shrink-0 text-[11px] text-emerald-700">✓ {st.message}</span>
                      ) : st?.state === "err" ? (
                        <span className="shrink-0 text-[11px] text-red-600">{st.message}</span>
                      ) : (
                        <button
                          type="button"
                          disabled={st?.state === "busy"}
                          onClick={() => proposeFromShortlist(k, m.shortlist!.shiftId, it.chefId, it.score)}
                          className="shrink-0 rounded-full bg-burgundy px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-white hover:bg-burgundy-900 disabled:opacity-50"
                        >
                          {st?.state === "busy" ? "…" : "Stel voor"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ))}
        {asked && (
          <div className="text-left" aria-live="polite">
            <span className="inline-flex items-center gap-1 rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-500">
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-400 [animation-delay:-0.3s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-400 [animation-delay:-0.15s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-400" />
            </span>
          </div>
        )}
        {chat.actions.map((action) => (
          <ActionCardView
            key={action.id}
            action={action}
            busy={busy}
            onDecide={(decision) => void call(`/api/ai/actions/${action.id}`, { decision })}
          />
        ))}
      </div>
      {note && (
        <p role="status" className={`text-sm ${note.bad ? "text-red-600" : "text-ink-700"}`}>
          {note.text}
        </p>
      )}
      {chat.notice && (
        <p role="status" className="text-sm text-ink-700">
          {chat.notice}{" "}
          <button type="button" onClick={() => void call(CHAT)} disabled={busy} className="underline">
            Kijk opnieuw
          </button>
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="flex gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy || chat.notice !== null}
          maxLength={MAX_QUESTION_CHARS}
          aria-label="Je vraag"
          placeholder="Vraag iets…"
          className="flex-1 rounded-md border border-ink-300 bg-white px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={busy || chat.notice !== null || !input.trim()}
          className="rounded-md bg-ink-900 px-4 py-2 text-sm text-white disabled:opacity-50"
        >
          {busy ? "…" : "Stuur"}
        </button>
      </form>
    </div>
  );
}


/* ---- mini-markdown (CHAT-MD) ----------------------------------------------
 * The model answers with **bold**, *italic*, `code` and bullet lines; until now the
 * widget rendered those literally ("**herinnering**" with visible asterisks — a real
 * owner screenshot). Full markdown is overkill for a chat bubble; this parses exactly
 * the subset the playbook produces, as React nodes — no innerHTML, so no injection
 * surface: model output stays DATA.
 */
function inlineMd(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  // **bold** · *italic* · `code`
  const re = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g;
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}:${i++}`;
    if (tok.startsWith("**")) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={key} className="rounded bg-black/10 px-1 text-[12px]">{tok.slice(1, -1)}</code>);
    else out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    last = m.index! + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => {
        const bullet = /^\s*[-•]\s+/.test(line);
        const content = inlineMd(bullet ? line.replace(/^\s*[-•]\s+/, "") : line, String(i));
        return (
          <span key={i} className={bullet ? "flex gap-1.5" : undefined}>
            {i > 0 && !bullet ? null : null}
            {bullet && <span aria-hidden>•</span>}
            <span>{content}</span>
            {"\n"}
          </span>
        );
      })}
    </>
  );
}

