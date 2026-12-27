"use client";

import { usePathname } from "next/navigation";
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { ActionCardView } from "@/components/ai/ActionCardView";
import { createChatSession, isBusy, waiting, type ChatSession, type Live, type Screen } from "@/components/ai/chat-session";
import { MAX_QUESTION_CHARS, type CanUndo, type ChatView } from "@/lib/ai/chat-view";
import type { ActionView } from "@/lib/ai/runtime/store";
import type { ShortlistEnvelope } from "@/lib/shortlist-envelope";

type Props = {
  variant?: "page" | "widget";
  /** Chat endpoint — defaults to the owner channel; the portal passes /api/ai/portal/chat. */
  endpoint?: string;
  /** Empty-state hint, tailored per persona. */
  placeholder?: string;
  /** Asked elsewhere on the page, which opened the chat. */
  question?: AskedElsewhere;
  /** The panel is on the screen. */
  open?: boolean;
};

/** `send`: the person typed it and pressed the button, so it goes at once. `prepared`: a line of "Klaar voor jou". */
export type AskedElsewhere = { prompt: string; send: boolean; prepared?: string };
/** What `cs-ai:ask` carries, the event with which a button elsewhere hands over a question. */
export function askedElsewhere(event: Event): AskedElsewhere {
  const { prompt, send, prepared } = (event as CustomEvent<Partial<AskedElsewhere> | undefined>).detail ?? {};
  return { prompt: typeof prompt === "string" ? prompt : "", send: send === true, ...(typeof prepared === "string" && { prepared }) };
}

/**
 * The chat with the assistant, on /admin/assistant (`variant="page"`) and in the floating
 * AssistantWidget (`variant="widget"`, a compact flex-column that scrolls internally).
 */
export function AssistantChat({ endpoint = "/api/ai/chat", question, open = true, ...shown }: Props) {
  const pathname = usePathname();
  const page = useRef(pathname);
  // `path` is read when a question goes out, not while this is drawn.
  // eslint-disable-next-line react-hooks/refs
  const [session] = useState(() => createChatSession({ endpoint, path: () => page.current }));
  const screen = useSyncExternalStore(session.subscribe, session.get, session.get);

  useEffect(() => {
    page.current = pathname;
  }, [pathname]);

  useEffect(() => {
    // Earlier versions kept the chat in the browser.
    try {
      for (const key of Object.keys(sessionStorage)) if (key.startsWith("ai-chat:")) sessionStorage.removeItem(key);
    } catch {
      // storage is blocked
    }
    return session.start();
  }, [session]);

  useEffect(() => {
    if (question) void session.arrive(question);
  }, [session, question]);

  useEffect(() => {
    if (open) session.look();
  }, [session, open]);

  // Somebody else can have logged in, or the answer came while the phone was locked.
  useEffect(() => {
    const look = () => document.visibilityState === "visible" && session.look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("pageshow", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("pageshow", look);
    };
  }, [session]);

  return <ChatScreen {...shown} open={open} portal={endpoint !== "/api/ai/chat"} screen={screen} session={session} />;
}

type ShownProps = Pick<Props, "variant" | "placeholder" | "open"> & {
  /** For a chef or client, not for the office. */
  portal: boolean;
  screen: Screen;
  session: Omit<ChatSession, "get" | "subscribe" | "start" | "arrive">;
};

/** The chat as it stands, without anything that asks the server. */
export function ChatScreen({
  variant = "page",
  placeholder = "Stel een vraag, bijvoorbeeld: “wie heeft z’n uren nog niet goedgekeurd?”",
  open = true,
  portal,
  screen,
  session,
}: ShownProps) {
  const { chat, input, asked, live, leaving, note, loaded, stopping, clearing, said } = screen;
  const busy = isBusy(screen);
  const isWidget = variant === "widget";
  const cards = waiting(chat);
  const log = useRef<HTMLDivElement>(null);
  /** Whoever scrolled up to read something is left alone. */
  const atEnd = useRef(true);
  const clearBox = useRef<HTMLDivElement>(null);
  const clearQuestion = useId();
  const clearAskedAt = useRef(0);

  // The button that was used is gone, so the keyboard and who hears the screen go on at the question.
  useEffect(() => {
    if (clearing) clearBox.current?.focus();
  }, [clearing]);

  useEffect(() => {
    if (asked) atEnd.current = true;
    if (atEnd.current) log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [chat, asked, live, open]);

  const doing = stopping ? "Stopt" : (live?.doing ?? (asked ? "Kijkt of je vraag is aangekomen" : "Bezig met een antwoord"));
  const decide: Decide = (decision, chosen, sure, leaveOut) => {
    // The card goes away, so the keyboard goes on from the chat.
    log.current?.focus();
    void session.decide(decision, chosen, sure, leaveOut);
  };
  const canUndo = chat.before.length > 0 || chat.messages.some(({ undo }) => undo?.said === null);

  return (
    <div className={isWidget ? "flex h-full flex-col gap-3" : "space-y-3"}>
      {chat.messages.length > 0 && (
        <div
          ref={clearBox}
          tabIndex={-1}
          {...(clearing && { role: "group", "aria-labelledby": clearQuestion })}
          className="flex flex-wrap items-center justify-end gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-burgundy"
        >
          {clearing ? (
            <>
              <p id={clearQuestion} className="min-w-0 flex-1 basis-48 text-sm text-ink-900">
                Het hele gesprek wissen? Dat kun je niet terugdraaien.
                {cards.length > 0 && " Wat nog op je antwoord wacht, vervalt."}
                {canUndo && ` Daarna kun je acties uit dit gesprek${chat.before.length > 0 ? " en eerdere gesprekken" : ""} niet meer ongedaan maken.`}
              </p>
              <button
                type="button"
                onClick={() => {
                  // The second half of a double click is not a yes.
                  if (Date.now() - clearAskedAt.current < 600) return;
                  log.current?.focus();
                  void session.clear();
                }}
                disabled={busy}
                className="min-h-11 rounded-md bg-red-800 px-4 py-2 text-sm text-white disabled:opacity-50 sm:min-h-9"
              >
                Ja, wis het gesprek
              </button>
              <button
                type="button"
                onClick={() => {
                  clearBox.current?.focus();
                  session.askToClear(false);
                }}
                className="min-h-11 rounded-md border border-ink-300 bg-white px-4 py-2 text-sm text-ink-700 sm:min-h-9"
              >
                Niet wissen
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                clearAskedAt.current = Date.now();
                session.askToClear(true);
              }}
              disabled={busy}
              className="min-h-6 font-ui text-[11px] uppercase tracking-[0.12em] text-ink-600 transition hover:text-ink-900 disabled:opacity-50"
            >
              Gesprek wissen
            </button>
          )}
        </div>
      )}
      <div
        ref={log}
        role="log"
        aria-label="Gesprek"
        // Read out whole when it is finished, below the field.
        aria-live="off"
        tabIndex={0}
        onScroll={({ currentTarget: el }) => (atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60)}
        className={`space-y-2 overflow-y-auto rounded-lg border border-ink-200 bg-white p-3 outline-none focus-visible:ring-2 focus-visible:ring-burgundy sm:p-4 ${
          isWidget ? "min-h-0 flex-1 overscroll-contain" : "max-h-[65dvh] min-h-[280px]"
        }`}
      >
        {chat.earlier && <p className="text-center text-xs text-ink-600">{chat.earlier}</p>}
        {chat.before.length > 0 && (
          <Before done={chat.before} busy={busy} onUndo={(id) => void session.undo(id)} />
        )}
        {loaded && chat.messages.length === 0 && !asked && (
          <div className="space-y-1 text-sm text-ink-600">
            <p>{placeholder}</p>
            <p className="text-xs">Je praat met een AI-assistent. Die kan fouten maken: controleer wat belangrijk is.</p>
          </div>
        )}
        <Messages messages={chat.messages} busy={busy} session={session} />
        {asked && <Bubble role="user" text={asked} />}
        <Cards actions={chat.actions} busy={busy} session={session} onDecide={decide} />
        {live && <LiveAnswer live={live} />}
      </div>

      <div className={busy && loaded ? "flex items-center justify-between gap-3" : "sr-only"}>
        <p role="status" className="min-w-0 break-words text-sm text-ink-700">
          {leaving !== null ? `Wordt over ${leaving} seconden verstuurd.` : busy && loaded ? `${doing}…` : said}
        </p>
        {leaving !== null && (
          <button
            type="button"
            onClick={() => {
              log.current?.focus();
              session.keep();
            }}
            className="min-h-11 shrink-0 rounded-md bg-ink-900 px-4 py-2 text-sm text-white sm:min-h-9"
          >
            Toch niet
          </button>
        )}
        {busy && loaded && leaving === null && (
          <button
            type="button"
            onClick={() => {
              log.current?.focus();
              void session.stop();
            }}
            disabled={stopping}
            className="min-h-11 shrink-0 rounded-md border border-ink-300 bg-white px-4 py-2 text-sm text-ink-900 disabled:opacity-50 sm:min-h-9"
          >
            Stop
          </button>
        )}
      </div>
      <div role="status" className="space-y-1 text-sm empty:absolute">
        {note && note.text !== chat.notice && (
          <p className={note.bad ? "text-red-700" : "text-ink-700"}>
            {note.text} {note.down && !chat.notice && stillWorks(portal, cards.length > 0, chat.approving)}
            {note.login && (
              <a href="/login" target="_blank" className="underline">
                Log opnieuw in
              </a>
            )}
          </p>
        )}
        {chat.notice && (
          <p className="text-ink-700">
            {chat.notice} {stillWorks(portal, cards.length > 0, chat.approving)}
          </p>
        )}
        {cards.length > 0 && !busy && input.trim() !== "" && (
          <p className="text-ink-700">Als je nu een vraag stuurt, vervalt wat hierboven nog op je antwoord wacht.</p>
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          log.current?.focus();
          void session.ask();
        }}
        className="flex items-end gap-2"
      >
        <textarea
          value={input}
          onChange={(e) => session.type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void session.ask();
          }}
          data-question
          rows={rowsFor(input)}
          maxLength={MAX_QUESTION_CHARS}
          enterKeyHint="send"
          aria-label="Je vraag"
          placeholder="Vraag iets…"
          // 16 px: a phone zooms in on a field with smaller text.
          className="min-h-11 min-w-0 flex-1 resize-none rounded-md border border-ink-300 bg-white px-3 py-2 text-base placeholder:text-ink-600"
        />
        <button
          type="submit"
          disabled={busy || chat.notice !== null || !input.trim()}
          className="min-h-11 rounded-md bg-ink-900 px-4 py-2 text-sm text-white disabled:opacity-50"
        >
          Stuur
        </button>
      </form>
      {chat.notice && (
        <button type="button" onClick={() => session.look()} disabled={busy} className="min-h-6 self-start text-sm text-ink-700 underline">
          Kijk opnieuw
        </button>
      )}
    </div>
  );
}

/** Without a key or budget a card can still be approved. Not when the assistant was switched off. */
function stillWorks(portal: boolean, cards: boolean, approving: boolean): string {
  if (portal) return "De rest van deze site werkt gewoon. Heb je haast, bel dan kantoor.";
  const works = "Rooster, uren en berichten werken gewoon";
  if (!cards) return `${works}.`;
  if (approving) return `${works}, en wat hierboven klaarstaat kun je nog goedkeuren of annuleren.`;
  return `${works}. Wat hierboven klaarstaat kun je nog annuleren. Goedkeuren kan pas weer als de assistent aanstaat.`;
}

/** About 38 letters fit on a line of a phone. The field grows up to six lines. */
const rowsFor = (text: string) => Math.min(6, text.split("\n").reduce((rows, line) => rows + 1 + Math.floor(line.length / 38), 0));

function Bubble({ role, text }: { role: "user" | "assistant"; text: string }) {
  return (
    <div className={role === "user" ? "text-right" : "text-left"}>
      <span className="sr-only">{role === "user" ? "Jij: " : "Assistent: "}</span>
      <span
        className={`inline-block max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-1.5 text-left text-sm [overflow-wrap:anywhere] ${
          role === "user" ? "bg-ink-900 text-white" : "bg-ink-100 text-ink-900"
        }`}
      >
        {role === "assistant" ? <RichText text={text} /> : text}
      </span>
    </div>
  );
}

/** The answer that is being written. When a part starts again its space stays, so nothing jumps. */
function LiveAnswer({ live: { finished, writing } }: { live: Live }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (box.current) box.current.style.minHeight = `${box.current.offsetHeight}px`;
  }, [finished, writing]);
  return (
    <div ref={box} className="space-y-2">
      {finished.map((text, i) => (
        <Bubble key={i} role="assistant" text={text} />
      ))}
      {writing.trim() && <Bubble role="assistant" text={writing} />}
    </div>
  );
}

/** Puts back what was done, or says that this happened. */
function Undo({ undo, busy, onUndo }: { undo: CanUndo; busy: boolean; onUndo: (id: string) => void }) {
  if (undo.said !== null) return <p className="mt-1 text-sm text-ink-600">{undo.said}</p>;
  return (
    <button
      type="button"
      onClick={({ currentTarget }) => {
        // It goes away, so the keyboard goes on from the chat.
        currentTarget.closest<HTMLElement>('[role="log"]')?.focus();
        onUndo(undo.id);
      }}
      disabled={busy}
      className={small}
    >
      Ongedaan maken
    </button>
  );
}
const small = "mt-1 min-h-11 rounded-md border border-ink-300 bg-white px-3 py-1 text-sm text-ink-700 disabled:opacity-50 sm:min-h-9";

/** A chat ends after a night, and what was done in it can be put back for thirty days. */
function Before({ done, busy, onUndo }: { done: ChatView["before"]; busy: boolean; onUndo: (id: string) => void }) {
  return (
    <details className="text-left text-sm text-ink-700">
      <summary className="min-h-6 cursor-pointer">Eerder gedaan, en nog ongedaan te maken ({done.length})</summary>
      <ul className="mt-2 space-y-2">
        {done.map(({ text, undo }) => (
          <li key={undo.id}>
            <p className="[overflow-wrap:anywhere]">{text}</p>
            <Undo undo={undo} busy={busy} onUndo={onUndo} />
          </li>
        ))}
      </ul>
    </details>
  );
}

type Decide = (decision: "approve" | "cancel", chosen: ActionView[], sure?: boolean, leaveOut?: number[]) => void;

function Cards({
  actions,
  busy,
  session,
  onDecide,
}: {
  actions: ActionView[];
  busy: boolean;
  session: ShownProps["session"];
  onDecide: Decide;
}) {
  const cards = actions.filter((action) => action.status === "pending");
  const kinds = [...new Set(cards.flatMap(({ together }) => together ?? []))];
  const groups = kinds.map((kind) => ({ kind, same: cards.filter(({ together }) => together === kind) })).filter(({ same }) => same.length > 1);
  if (actions.length === 0) return null;
  return (
    <section aria-label="Acties die op je wachten" className="space-y-2">
      {cards.length > 1 && <p className="text-sm font-medium text-ink-900">{cards.length} acties wachten op je antwoord.</p>}
      {groups.map(({ kind, same }) => (
        <button
          key={kind}
          type="button"
          onClick={() => onDecide("approve", same)}
          disabled={busy}
          className="min-h-11 rounded-md bg-ink-900 px-4 py-2 text-left text-sm text-white disabled:opacity-50 sm:min-h-9"
        >
          Keur alle {same.length} goed: {kind}
        </button>
      ))}
      <ul className="space-y-2">
        {actions.map((action) => (
          <li key={action.id}>
            <ActionCardView
              action={action}
              busy={busy}
              onDecide={(decision, sure, leaveOut) => onDecide(decision, [action], sure, leaveOut)}
              onChange={(draft) => session.change(action, draft)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Everything that was said, with a thumb up or down per answer. Does not follow every letter that arrives. */
const Messages = memo(function Messages({
  messages,
  busy,
  session,
}: Pick<ChatView, "messages"> & { busy: boolean; session: ShownProps["session"] }) {
  // 👍/👎 per answer — the learning loop's intake (POST /api/ai/feedback).
  const [rated, setRated] = useState<ReadonlySet<string>>(new Set());

  /** Optimistic, fire-and-forget (feedback may never block chat). */
  function sendFeedback(i: number, verdict: "up" | "down") {
    const answer = messages[i]?.content ?? "";
    setRated((r) => new Set(r).add(answer));
    const question = messages.slice(0, i).findLast((m) => m.role === "user")?.content ?? null;
    void fetch("/api/ai/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verdict, question, answer }),
    }).catch(() => {
      // best-effort — losing one rating is fine, annoying the user is not
    });
  }

  return messages.map((m, i) => (
    <div key={`${m.role}-${i}`}>
      <Bubble role={m.role} text={m.content} />
      {m.role === "assistant" && (
        <div className="mt-0.5 flex items-center gap-1">
          {rated.has(m.content) ? (
            <span className="text-xs text-ink-600">Bedankt, genoteerd.</span>
          ) : (
            (["up", "down"] as const).map((verdict) => (
              <button
                key={verdict}
                type="button"
                onClick={() => sendFeedback(i, verdict)}
                aria-label={verdict === "up" ? "Goed antwoord" : "Slecht antwoord"}
                title={verdict === "up" ? "Goed antwoord" : "Slecht antwoord"}
                className="grid h-8 w-8 place-items-center rounded text-sm opacity-60 transition hover:bg-ink-100 hover:opacity-100 focus-visible:opacity-100"
              >
                {verdict === "up" ? "👍" : "👎"}
              </button>
            ))
          )}
        </div>
      )}
      {m.undo ? <Undo undo={m.undo} busy={busy} onUndo={(id) => void session.undo(id)} /> : null}
      {m.rest ? (
        <button type="button" onClick={() => void session.askFor(m.rest!)} disabled={busy} className={small}>
          Zet de rest klaar
        </button>
      ) : null}
      {m.role === "assistant" && m.shortlist && m.shortlist.items.length > 0 ? <Shortlist {...m.shortlist} /> : null}
    </div>
  ));
});

/** P5a-2: one row per chef with a "Stel voor" button that runs the same audited propose the
 *  fill-drawer uses (owner channel, behind AI_SHORTLIST_ACTIONS_ENABLED). The click is the
 *  confirmation; the mutation is idempotent (already_proposed) so a re-click is harmless. */
function Shortlist({ shiftId, items }: ShortlistEnvelope) {
  const [clicked, setClicked] = useState<Record<string, { state: "busy" | "done" | "err"; message?: string }>>({});

  async function propose(chefId: string, matchScore: number) {
    setClicked((all) => ({ ...all, [chefId]: { state: "busy" } }));
    const res = await fetch("/api/ai/shortlist/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shiftId, chefId, matchScore }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
    const message = data?.message ?? (data?.ok ? "Voorgesteld." : data ? "Niet gelukt." : "Verbinding mislukt.");
    setClicked((all) => ({ ...all, [chefId]: { state: data?.ok ? "done" : "err", message } }));
  }

  return (
    <div className="mt-1.5 space-y-1.5 text-left">
      {items.map((it) => {
        const st = clicked[it.chefId];
        return (
          <div key={it.chefId} className="flex items-center justify-between gap-2 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5">
            <div className="min-w-0 break-words">
              <span className="text-sm text-ink-900">{it.chefName}</span>
              <span className="ml-1.5 rounded-full bg-ink-100 px-1.5 py-0.5 text-[11px] text-ink-600">score {it.score}</span>
              {it.reason ? <p className="text-xs text-ink-600">{it.reason}</p> : null}
              {it.warning ? <p className="text-xs text-amber-800">Let op: {it.warning}</p> : null}
            </div>
            {st && st.state !== "busy" ? (
              <span role="status" className={`shrink-0 text-xs ${st.state === "done" ? "text-emerald-800" : "text-red-700"}`}>
                {st.message}{" "}
                {st.state === "err" ? (
                  <a href={`/admin/business/shifts/${shiftId}?chef=${it.chefId}`} className="underline">
                    Bekijk de dienst
                  </a>
                ) : null}
              </span>
            ) : (
              <button
                type="button"
                disabled={st?.state === "busy"}
                onClick={() => void propose(it.chefId, it.score)}
                className="min-h-9 shrink-0 rounded-full bg-burgundy px-3 py-1 font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-white hover:bg-burgundy-900 disabled:opacity-50"
              >
                {st?.state === "busy" ? "…" : "Stel voor"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ---- mini-markdown (CHAT-MD) ----------------------------------------------
 * The model answers with **bold**, *italic*, `code` and bullet lines; until now the
 * widget rendered those literally ("**herinnering**" with visible asterisks — a real
 * owner screenshot). Full markdown is overkill for a chat bubble; this parses exactly
 * the subset the assistant writes, as React nodes — no innerHTML, so no injection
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

