/** What the server and the chat on the screen tell each other. Safe to import in the browser. */
import type { ActionView } from "@/lib/ai/waiting-actions";
import type { ShortlistEnvelope } from "@/lib/shortlist-envelope";

/** The longest question somebody can type. */
export const MAX_QUESTION_CHARS = 8000;

export type ChatView = {
  /** Null as long as nothing was said. */
  conversationId: string | null;
  messages: { role: "user" | "assistant"; content: string; shortlist?: ShortlistEnvelope }[];
  /** Actions that wait for a decision or are being carried out. */
  actions: ActionView[];
  /** Why no question can be asked now. Null: go ahead. */
  notice: string | null;
  /** The action that was clicked had already been decided: this is what came of it. */
  outcome?: string;
};
