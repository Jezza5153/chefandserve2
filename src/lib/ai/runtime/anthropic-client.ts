/** The connection with Claude, and the only file that knows the supplier's library. */
import Anthropic, { AnthropicError, APIError } from "@anthropic-ai/sdk";

export { AnthropicError, APIError };
export type ClaudeRequest = Parameters<Anthropic["beta"]["messages"]["stream"]>[0];
export type ClaudeMessage = Anthropic.Beta.BetaMessage;

/** `fetch` is for a test, which hands in the stand-in of scripts/lib/fake-claude.ts. */
export function createAnthropicClient(apiKey: string, fetch?: typeof globalThis.fetch): Anthropic {
  return new Anthropic({
    apiKey,
    fetch,
    // The brain itself decides what is worth another try, and for how long.
    maxRetries: 0,
    /** Until the answer starts. */
    timeout: 60_000,
    /** Silence halfway an answer. The newest models can be quiet for 30 seconds while they work. */
    streamIdleTimeout: 90_000,
    // What the library logs can hold the conversation.
    logLevel: "off",
  });
}
