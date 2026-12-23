/**
 * What the chat on the screen does, apart from how it looks. The server keeps the chat; this shows
 * what the server says and stores nothing in the browser.
 *
 * An answer arrives while it is written. When the connection falls away the server finishes it, so
 * then this only asks how the chat stands. It never sends a question or a yes a second time.
 */
import type { ChatEvent, ChatView } from "@/lib/ai/chat-view";
import type { ActionView } from "@/lib/ai/runtime/store";

export type Live = {
  /** Text of this answer that is finished: something was looked up after it. */
  finished: string[];
  /** The text that is being written. */
  writing: string;
  doing: string;
};
/** `passing`: gone as soon as the server answers again. `down`: the assistant itself does not work now. */
type Note = { text: string; bad: boolean; login?: boolean; passing?: boolean; down?: boolean };

export type Screen = {
  chat: ChatView;
  /** The server told how the chat stands. */
  loaded: boolean;
  input: string;
  /** Sent, and not yet in the chat of the server. */
  asked: string | null;
  /** The answer that arrives here. Null: nothing is being answered, or it goes on without this screen. */
  live: Live | null;
  /** A yes that goes to somebody else waits this many seconds, so the person can still say no. Null: none. */
  leaving: number | null;
  stopping: boolean;
  /** Asks whether the chat may really go. */
  clearing: boolean;
  note: Note | null;
  /** What was added to the chat last, once and whole, for who hears the screen. */
  said: string;
};

type Card = Pick<ActionView, "id" | "version"> & Partial<Pick<ActionView, "later">>;
export type ChatSession = ReturnType<typeof createChatSession>;

const CHAT = "/api/ai/conversation";
const STOP = "/api/ai/stop";
const PREPARED = "/api/ai/prepared";
/** Of Auth.js: who is logged in, or `null`. */
const WHO = "/api/auth/session";
const THINKS = "Denkt na";
const NO_CONNECTION: Note = { text: "Er is geen verbinding. Ik probeer het vanzelf opnieuw.", bad: true, passing: true };
const NOT_THERE: Note = { text: "De assistent is even niet bereikbaar. Ik probeer het vanzelf opnieuw.", bad: true, passing: true, down: true };
const DROPPED: Note = { text: "De verbinding viel weg. Ik kijk hoe het ervoor staat.", bad: true, passing: true };
const WENT_WRONG = "Er ging iets mis. Probeer het zo opnieuw.";
const COMES_BACK = "Wat je had getypt, staat hier weer zodra je zelf bent ingelogd.";
const STOOD_STILL: Note = { text: "Er is niets verstuurd: deze pagina stond een tijd stil. Klik opnieuw als het nog mag.", bad: false };
const BUSY: Note = { text: "De assistent is nog bezig. Probeer het zo opnieuw.", bad: false };
const NOT_SENT: Note = { text: "Er is niets verstuurd. De kaart wacht nog.", bad: false };
const STARTS: Live = { finished: [], writing: "", doing: THINKS };
const EMPTY: ChatView = {
  conversationId: null,
  messages: [],
  before: [],
  actions: [],
  answering: false,
  earlier: null,
  notice: null,
  approving: true,
};

const LOOK_AT_MOST_MS = 60_000;

/** Nothing new can be asked or decided now. */
export const isBusy = ({ loaded, live, leaving, asked, stopping, chat }: Screen) =>
  !loaded || live !== null || leaving !== null || asked !== null || stopping || chat.answering;
export const waiting = ({ actions }: ChatView) => actions.filter((action) => action.status === "pending");

export function createChatSession({
  endpoint,
  path,
  send = (url, init) => fetch(url, init),
  lookEvery = 4_000,
  silentMs = 45_000,
  holdMs = 20_000,
}: {
  /** Where a question goes. */
  endpoint: string;
  /** The page the person is on. */
  path: () => string;
  send?: (url: string, init?: RequestInit) => Promise<Response>;
  /** While an answer is made without this screen, and without a connection. */
  lookEvery?: number;
  /** The server gives a sign of life every 15 seconds. After this the connection is dead. */
  silentMs?: number;
  /** How long somebody can change their mind before a message leaves. */
  holdMs?: number;
}) {
  let screen: Screen = {
    chat: EMPTY,
    loaded: false,
    input: "",
    asked: null,
    live: null,
    leaving: null,
    stopping: false,
    clearing: false,
    note: null,
    said: "",
  };
  const listeners = new Set<() => void>();
  const set = (more: Partial<Screen>) => {
    screen = { ...screen, ...more };
    for (const heard of listeners) heard();
  };

  /** Everything that asks the server gets a number. What an older one brings in is not shown any more. */
  let latest = 0;
  let closed = false;
  let loading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = lookEvery;
  let firstLoad: Promise<void> = Promise.resolve();
  let lastArrived: object | null = null;
  let reading: AbortController | null = null;
  let started: Promise<void> = Promise.resolve();
  /** The question was not there at the first look. */
  let missed = false;
  /** The last question that a button put in the field. */
  let placed = "";
  /** The chat as it was when nothing was being answered. */
  let before = EMPTY;
  /** Who sits here, by the id of the account. Null: nobody is logged in. Undefined: not known yet. */
  let person: string | null | undefined;
  /** What each of them had typed when they left. Only here, and only for whoever typed it. */
  const typedBy = new Map<string, string>();
  /** Whoever just left had typed something. */
  let keeps = false;
  let lastWho = 0;
  /** Ends the wait before a message leaves. False: it does not go. */
  let endHold: ((goes: boolean) => void) | null = null;

  const lookAgain = () => {
    clearTimeout(timer);
    if (!closed) timer = setTimeout(() => void load(), wait);
  };
  const giveBack = (question: string) => set({ asked: null, input: together(question, screen.input) });

  /** Somebody else sits here, or nobody. What was typed goes with the person, like their chat. */
  function becomes(now: string | null): boolean {
    lastWho++;
    const was = person;
    person = now;
    if (was === now || (was === undefined && now !== null)) return false;
    endHold?.(false);
    const typed = together(screen.asked ?? "", screen.input);
    if (was) typedBy.set(was, typed);
    keeps = Boolean(was && typed);
    placed = "";
    before = EMPTY;
    set({ chat: EMPTY, asked: null, live: null, clearing: false, said: "", input: (now && typedBy.get(now)) || "" });
    return true;
  }

  async function whoIsHere(): Promise<void> {
    const mine = ++lastWho;
    const res = await send(WHO).catch(() => null);
    const session = res?.ok ? ((await res.json().catch(() => undefined)) as { user?: { id?: string } } | null | undefined) : undefined;
    if (session === undefined || mine !== lastWho || closed) return;
    if (!becomes(session?.user?.id || null)) return;
    reading?.abort();
    set({ loaded: false });
    void load();
  }

  /** The chat as the server has it, when nothing arrives here any more. */
  function show(chat: ChatView): void {
    const { asked } = screen;
    const note = screen.note?.passing || screen.note?.login ? null : screen.note;
    set({ chat, loaded: true, live: null, note });
    if (asked !== null && arrived(before, chat, asked)) set({ asked: null });
    if (chat.answering) return lookAgain();
    if (screen.asked !== null) {
      // The connection can be gone while the question is still on its way: look a second time.
      if (!missed) {
        missed = true;
        return lookAgain();
      }
      giveBack(screen.asked);
      set({ note: note ?? { text: "Je vraag is niet aangekomen. Hij staat weer in het veld.", bad: true } });
    }
    const said = news(before, chat);
    if (said || chat.conversationId !== before.conversationId) set({ said });
    before = chat;
  }

  /** What came of a card that somebody else decided first. While that is being carried out it is not the last word. */
  const tell = ({ outcome, answering }: ChatView) => {
    if (outcome) set({ note: { text: outcome, bad: false, passing: answering } });
  };

  function refused(status: number, error: string | undefined): void {
    const login = status === 401;
    if (login) {
      becomes(null);
      before = EMPTY;
    }
    set({
      note: { text: [error ?? WENT_WRONG, ...(login && keeps ? [COMES_BACK] : [])].join(" "), bad: true, login, down: status >= 500 },
      ...(login && { chat: EMPTY, said: "" }),
    });
  }

  async function load(): Promise<void> {
    clearTimeout(timer);
    const mine = ++latest;
    loading = true;
    const res = await send(CHAT).catch(() => null);
    const answer = (await res?.json().catch(() => null)) as (ChatView & { error?: string }) | null;
    loading = false;
    if (mine !== latest || closed) return;
    if (!res || !answer || res.status >= 500 || res.status === 429) {
      wait = Math.min(wait * 2, LOOK_AT_MOST_MS);
      if (res?.status !== 429) set({ note: res ? NOT_THERE : NO_CONNECTION });
      return lookAgain();
    }
    // Without a connection it could not ask that either.
    if (person === undefined && wait > lookEvery) void whoIsHere();
    wait = lookEvery;
    if (res.ok) {
      if (!screen.loaded) before = answer;
      return show(answer);
    }
    set({ live: null });
    if (screen.asked !== null) giveBack(screen.asked);
    refused(res.status, answer.error);
  }

  const events: { [T in ChatEvent["type"]]: (event: Extract<ChatEvent, { type: T }>) => void } = {
    chat: ({ chat }) => set({ chat, asked: null, live: chat.answering ? STARTS : null }),
    doing: ({ text }) => {
      const { finished, writing } = screen.live ?? STARTS;
      set({ live: { finished: writing.trim() ? [...finished, writing] : finished, writing: "", doing: text } });
    },
    text: ({ text }) => {
      const { finished, writing } = screen.live ?? STARTS;
      set({ live: { finished, writing: writing + text, doing: "Schrijft het antwoord" } });
    },
    reset: () => set({ live: { ...(screen.live ?? STARTS), writing: "", doing: "Begint opnieuw aan dit antwoord" } }),
    error: ({ status, error }) => refused(status, error),
  };

  /**
   * Send something once and follow the answer. "lost": nobody knows whether it arrived, so look.
   * "over": something newer took its place, like a stop.
   */
  async function run(url: string, body: object, doing: string): Promise<"answered" | "refused" | "lost" | "over"> {
    clearTimeout(timer);
    const mine = ++latest;
    const current = () => mine === latest && !closed;
    const connection = new AbortController();
    reading = connection;
    let hasStarted = () => {};
    started = new Promise((resolve) => (hasStarted = resolve));
    let silence: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(silence);
      silence = setTimeout(() => connection.abort(), silentMs);
    };
    set({ note: null, clearing: false, live: { ...STARTS, doing } });
    alive();
    try {
      const res = await send(url, { ...post(body), signal: connection.signal });
      if (!res.headers.get("Content-Type")?.startsWith("application/x-ndjson")) {
        const answer = (await res.json()) as ChatView & { error?: string };
        if (!current()) return "over";
        if (res.ok) show(answer);
        else set({ live: null });
        if (res.ok) tell(answer);
        if (!res.ok) refused(res.status, answer.error);
        return res.ok ? "answered" : "refused";
      }
      let last: ChatEvent | undefined;
      let failed = false;
      for await (const line of linesOf(res.body!)) {
        if (!current()) return "over";
        alive();
        if (!line) continue;
        last = JSON.parse(line) as ChatEvent;
        failed ||= last.type === "error";
        events[last.type](last as never);
        hasStarted();
      }
      if (!current()) return "over";
      if (last?.type !== "chat") return "lost";
      show(last.chat);
      return failed ? "refused" : "answered";
    } catch {
      return current() ? "lost" : "over";
    } finally {
      clearTimeout(silence);
      hasStarted();
    }
  }

  /** The connection fell away, or the server said no: show how the chat really stands. */
  async function lookAfter(how: "refused" | "lost"): Promise<void> {
    if (how === "lost") set({ note: DROPPED, live: null });
    if (!screen.note?.login) await load();
  }

  async function ask(typed = screen.input): Promise<void> {
    const question = typed.trim();
    if (!question || isBusy(screen) || screen.chat.notice !== null) return;
    missed = false;
    set({ asked: question, ...(typed === screen.input && { input: "" }) });
    const how = await run(endpoint, { conversationId: screen.chat.conversationId, text: question, path: path() }, THINKS);
    // When a login just ended the question left with the person.
    if (how === "refused" && (!screen.note?.login || screen.asked !== null)) giveBack(question);
    if (how === "lost" || how === "refused") await lookAfter(how);
  }

  /** Put the card of this line of "Klaar voor jou" in the chat. The server knows what it is. */
  async function prepare(key: string): Promise<void> {
    if (isBusy(screen)) return set({ note: BUSY });
    const how = await run(PREPARED, { key }, "Zet het klaar");
    if (how === "refused" || how === "lost") await lookAfter(how);
  }

  /**
   * The same answer for each of these cards, one after the other. Stops at the first one that did not
   * arrive. `sure`: the person said yes at the second step. `leaveOut`: the lines without a tick. What
   * goes to somebody else waits first.
   */
  async function decide(decision: "approve" | "cancel", cards: Card[], sure = false, leaveOut: number[] = []): Promise<void> {
    if (isBusy(screen)) return;
    const approve = decision === "approve";
    if (approve && holdMs > 0 && cards.some((card) => card.later) && !(await hold())) return;
    for (const { id, version } of cards) {
      const yes = { decision, version, sure, ...(leaveOut.length > 0 && { leaveOut }) };
      const how = await run(`/api/ai/actions/${id}`, approve ? yes : { decision }, approve ? "Voert het uit" : "Annuleert het");
      if (how === "refused" || how === "lost") await lookAfter(how);
      if (how !== "answered" || screen.stopping) return;
    }
  }

  /** Time to change your mind. Nothing has left yet, so when this page closes the card still waits. */
  function hold(): Promise<boolean> {
    const until = Date.now() + holdMs;
    return new Promise((resolve) => {
      const wakeUp = setTimeout(() => {
        // A phone that was locked goes on where it was. Nobody saw those seconds go by.
        const stoodStill = Date.now() - until > 10_000;
        endHold?.(!stoodStill);
        if (stoodStill) set({ note: STOOD_STILL });
      }, holdMs);
      endHold = (goes) => {
        clearTimeout(wakeUp);
        endHold = null;
        set({ leaving: null });
        resolve(goes);
      };
      set({ leaving: Math.round(holdMs / 1000), note: null, clearing: false });
    });
  }

  /** Put back what was done. */
  async function undo(id: string): Promise<void> {
    if (isBusy(screen)) return;
    const how = await run(`/api/ai/actions/${id}`, { decision: "undo" }, "Maakt het ongedaan");
    if (how === "refused" || how === "lost") await lookAfter(how);
  }

  /** Put another text on a card. Gives back what went wrong; null: the card has the new text. */
  async function change({ id, version }: Card, draft: { text: string; subject?: string }): Promise<string | null> {
    if (isBusy(screen)) return BUSY.text;
    const mine = ++latest;
    const res = await send(`/api/ai/actions/${id}`, post({ decision: "change", version, ...draft })).catch(() => null);
    const answer = (await res?.json().catch(() => null)) as (ChatView & { error?: string }) | null;
    if (!res || !answer) return "Er is geen verbinding. Je tekst staat nog hier. Probeer het zo opnieuw.";
    if (res.ok) {
      if (mine === latest) show(answer);
      tell(answer);
      return null;
    }
    const error = answer.error ?? WENT_WRONG;
    if (res.status === 401 || res.status === 404) refused(res.status, error);
    if (res.status === 404 || res.status === 409) void load();
    return error;
  }

  /** Ends the answer on the server, also one that was asked on another screen. */
  async function stop(): Promise<void> {
    if (screen.stopping) return;
    set({ stopping: true });
    // Before the question is in the chat there is nothing to stop yet.
    await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    const res = await send(STOP, { method: "POST" }).catch(() => null);
    const chat = res?.ok ? ((await res.json().catch(() => null)) as ChatView | null) : null;
    if (chat) {
      latest++;
      reading?.abort();
      show(chat);
    }
    set({ stopping: false, ...(!chat && { note: { text: "Stoppen is niet gelukt. Probeer het opnieuw.", bad: true } }) });
  }

  async function clear(): Promise<void> {
    set({ clearing: false });
    const res = await send(CHAT, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return set({ note: { text: "Het gesprek is niet gewist. Probeer het opnieuw.", bad: true } });
    latest++;
    before = { ...EMPTY, notice: screen.chat.notice };
    set({ chat: before, note: null, said: "Het gesprek is gewist." });
  }

  return {
    get: () => screen,
    subscribe: (heard: () => void) => {
      listeners.add(heard);
      return () => void listeners.delete(heard);
    },
    /** Load the chat. Gives back how to end it; the server goes on with an answer that is being made. */
    start: () => {
      closed = false;
      firstLoad = load();
      void whoIsHere();
      return () => {
        closed = true;
        endHold?.(false);
        clearTimeout(timer);
        reading?.abort();
      };
    },
    /** The screen was away for a while: is this still how it stands? */
    look: () => {
      void whoIsHere();
      if (screen.live === null && !screen.stopping && !loading) void load();
    },
    type: (input: string) => set({ input }),
    /** A question from a button or field elsewhere on the page. Sent at once only when nothing gets lost by it. */
    arrive: async (question: { prompt: string; send: boolean; prepared?: string }) => {
      if (question === lastArrived || !(question.prepared || question.prompt.trim())) return;
      lastArrived = question;
      await null; // React starts everything twice while developing
      await firstLoad;
      const { prompt, send: now, prepared } = question;
      if (prepared) return prepare(prepared);
      if (now && !isBusy(screen) && screen.chat.notice === null && waiting(screen.chat).length === 0) return ask(prompt);
      // Another button can take its place. What somebody typed stays.
      const typed = screen.input === placed ? "" : screen.input.trim();
      placed = typed ? "" : prompt;
      set({ input: typed ? `${typed}\n\n${prompt}` : prompt });
    },
    ask: () => ask(),
    /** The question of a button in the chat. What somebody was typing stays. */
    askFor: (question: string) => ask(question),
    decide,
    /** The person changed their mind: nothing leaves, and the card still waits. */
    keep: () => {
      if (!endHold) return;
      endHold(false);
      set({ note: NOT_SENT });
    },
    undo,
    change,
    stop,
    /** The question before `clear`, and the way back from it. */
    askToClear: (clearing: boolean) => set({ clearing }),
    clear,
  };
}

const together = (...texts: string[]) => texts.filter((text) => text.trim()).join("\n\n");

const post = (body: object): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function* linesOf(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    const lines = (rest + decoder.decode(value, { stream: !done })).split("\n");
    rest = lines.pop()!;
    yield* lines;
    if (done) return;
  }
}

const questions = ({ messages }: ChatView) => messages.filter((message) => message.role === "user");

/** Did the server get this question after `before`? The same words can have been asked earlier. */
function arrived(before: ChatView, chat: ChatView, question: string): boolean {
  const more = chat.conversationId !== before.conversationId || questions(chat).length > questions(before).length;
  return more && questions(chat).at(-1)?.content === question;
}

/** What the assistant added to the chat, as text without marks, and which actions wait. */
function news(before: ChatView, chat: ChatView): string {
  const old = before.messages.map((message) => message.content);
  const added = chat.messages.filter(({ role, content }) => {
    const known = old.indexOf(content);
    if (known >= 0) old.splice(known, 1);
    return known < 0 && role === "assistant";
  });
  const cards = waiting(chat).filter(({ id }) => !before.actions.some((action) => action.id === id));
  return [
    ...added.map(({ content }) => content.replace(/\*\*|`/g, "")),
    ...(cards.length ? [`Wacht op je antwoord: ${cards.map(({ card }) => card.title).join(", ")}.`] : []),
  ].join("\n");
}
