/**
 * Claude without a key, a network or a bill: a `fetch` for the real @anthropic-ai/sdk client.
 *
 *   const claude = fakeClaude([
 *     [thinks(), says("Ik kijk even."), calls("hours__list", { week: 12 })],
 *     says("Er staan 3 uren open."),
 *   ]);
 *   const client = new Anthropic({ apiKey: "test-key", fetch: claude.fetch });
 *   // … run the assistant …
 *   claude.requests[1].body.messages; // what was sent
 *   claude.done(); // at the end of every test
 *
 * Each request plays the next line of the script, streamed or in one piece, whichever it asks for.
 * The library repeats a failed call by itself (`maxRetries`), and every repeat plays a line too.
 *
 * A request that breaks a rule of the service, or that does not continue the conversation, gets a
 * 400 that names the rule and the place. `done()` throws it again, for when the app hid it.
 * All requests are one conversation, until the script says `newConversation` or `changeMeant`.
 */
import { errorBody, prepare, render, type Answer, type Step } from "./fake-claude-answers";
import { checkContinues, checkEnding, type Exchange } from "./fake-claude-history";
import { BrokenRule, checkRequest, refuse, type RequestBody } from "./fake-claude-rules";

export * from "./fake-claude-answers";
export type { Block, Message, Tool } from "./fake-claude-rules";

type SentRequest = { body: RequestBody; betas: string[]; headers: Headers };

export function fakeClaude(script: Step[]) {
  const lines = prepare(script);
  const requests: SentRequest[] = [];
  const problems: string[] = [];
  let last: Exchange | null = null;
  let mayDiffer = false;

  async function answer(request: SentRequest, signal: AbortSignal | null | undefined): Promise<Response> {
    const { body, betas } = request;
    const n = requests.length;
    for (let line = lines[0]; line?.kind === "mark"; line = lines[0]) {
      if (line.mark === "new conversation") last = null;
      else mayDiffer = true;
      lines.shift();
    }
    checkRequest(body, betas);
    checkEnding(last, body);
    if (last && !mayDiffer) checkContinues(last, body);

    const line = lines.shift() as Answer | undefined;
    if (!line) refuse("script", "no answer was prepared for this request", "fake-claude");
    if (line.kind === "failure") {
      if (line.status === null) throw new TypeError(line.message);
      return respond(n, line.status, errorBody(line, `req_${n}`), line.headers);
    }

    const { message, events, given } = render(line, body, `msg_${n}`);
    // Only an answer that arrived completely becomes part of the conversation.
    const arrived = () => {
      last = { body, given, stop: line.stop };
      mayDiffer = false;
    };
    if (body.stream) {
      const stream = eventStream(events, line.trouble, signal, arrived);
      return respond(n, 200, stream, { "content-type": "text/event-stream" });
    }
    if (line.trouble === "silence") await aborted(signal);
    if (line.trouble) throw new TypeError("terminated");
    arrived();
    return respond(n, 200, JSON.stringify(message));
  }

  return {
    fetch: async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (init.method?.toUpperCase() !== "POST" || url.pathname !== "/v1/messages") {
        problems.push(`${init.method} ${url.pathname}: only POST /v1/messages has answers here`);
        throw new TypeError(problems.at(-1));
      }
      init.signal?.throwIfAborted();
      const headers = new Headers(init.headers);
      const betas = (headers.get("anthropic-beta") ?? "").split(",").map((name) => name.trim()).filter(Boolean);
      const request = { body: JSON.parse(String(init.body)) as RequestBody, betas, headers };
      requests.push(request);
      try {
        return await answer(request, init.signal);
      } catch (err) {
        if (!(err instanceof BrokenRule)) throw err;
        const n = requests.length;
        problems.push(`request ${n}: ${err.message}`);
        const type = err.status === 404 ? "not_found_error" : "invalid_request_error";
        return respond(n, err.status, errorBody({ type, message: err.message }, `req_${n}`));
      }
    },

    /** Every request that came in, also the ones that were refused. */
    requests,

    /** Throws when a rule was broken, or when the script and the requests do not match. */
    done(): void {
      const left = lines.filter((line) => line.kind !== "mark").length;
      const all = left > 0 ? [...problems, `${left} prepared answer(s) were never asked for`] : problems;
      if (all.length > 0) throw new Error(`fake-claude:\n- ${all.join("\n- ")}`);
    },
  };
}

const respond = (n: number, status: number, content: BodyInit, headers: Record<string, string> = {}) =>
  new Response(content, { status, headers: { "content-type": "application/json", "request-id": `req_${n}`, ...headers } });

const aborted = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));

/** Sends one event for every time the reader asks, so a reader that stops halfway misses the rest. */
function eventStream(
  events: string[],
  trouble: string | undefined,
  signal: AbortSignal | null | undefined,
  arrived: () => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
      async pull(controller) {
        if (next < events.length) {
          controller.enqueue(encoder.encode(events[next++]));
          if (next === events.length && !trouble) arrived();
          return;
        }
        if (trouble === "silence") await aborted(signal);
        if (trouble === "broken connection") controller.error(new TypeError("terminated"));
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}
