import { after } from "next/server";

import type { ChatEvent } from "@/lib/ai/chat-view";

export type Say = (event: ChatEvent) => void;

/** A phone, or something between the phone and us, closes a connection on which nothing happens. */
const STILL_HERE_MS = 15_000;

/**
 * An answer that arrives while it is made: one event per line, an empty line as a sign of life.
 *
 * The work does not depend on the reader. Whoever closes the page or loses the connection finds the
 * result in the chat later; only the stop button ends it (`stopTurn`).
 */
export function streamed(work: (say: Say) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (line: string) => {
        try {
          controller.enqueue(encoder.encode(`${line}\n`));
        } catch {
          // Nobody reads along any more.
        }
      };
      const stillHere = setInterval(() => write(""), STILL_HERE_MS);
      const done = work((event) => write(JSON.stringify(event)))
        .catch((err: unknown) => console.error("[ai] an answer broke off:", err instanceof Error ? err.message : err))
        .finally(() => {
          clearInterval(stillHere);
          try {
            controller.close();
          } catch {
            // Closed by the reader.
          }
        });
      // A function may be frozen as soon as its answer has ended. This one is finished first.
      try {
        after(done);
      } catch {
        // Only inside a request of Next, so not in a test.
      }
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      // no-transform: compression would hold the lines back until there are enough of them.
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
