/** What the server and the chat on the screen tell each other. Safe to import in the browser. */
import type { ActionView } from "@/lib/ai/runtime/store";
import type { ShortlistEnvelope } from "@/lib/shortlist-envelope";

/** The longest question somebody can type. */
export const MAX_QUESTION_CHARS = 8000;
/** The longest text and subject somebody can give a message on a card. */
export const MAX_DRAFT_CHARS = 20_000;
export const MAX_SUBJECT_CHARS = 200;

export type ChatView = {
  /** Null as long as nothing was said. */
  conversationId: string | null;
  messages: { role: "user" | "assistant"; content: string; shortlist?: ShortlistEnvelope }[];
  /** Actions that wait for a decision or are being carried out. */
  actions: ActionView[];
  /** An answer is being made or an action carried out, for this screen or another one. More follows. */
  answering: boolean;
  /** Said once, above the chat, when the chat before this one is no longer shown. */
  earlier: string | null;
  /** Why no question can be asked now. Null: go ahead. */
  notice: string | null;
  /** What to know of the card that was clicked: it was decided already, or more changed on it than the text. */
  outcome?: string;
};

/** What comes back on a question or a decision while it is worked on: one per line, as JSON. */
export type ChatEvent =
  /** The chat as the server has it. It replaces everything on the screen; text after it is new. */
  | { type: "chat"; chat: ChatView }
  /** What the assistant is doing now. The text before it is finished. */
  | { type: "doing"; text: string }
  /** The next piece of the text that is being written. */
  | { type: "text"; text: string }
  /** The text that is being written is void: this part starts again. */
  | { type: "reset" }
  /** It did not work. `status` means the same as the status of an answer. */
  | { type: "error"; status: number; error: string };
