/**
 * The record of a chat with the assistant. One conversation per user per surface. Only the server
 * writes it: what the person typed, what the assistant answered and what came of an action. The
 * next question is answered from this record, never from what a browser says was said.
 *
 * Capped, so a long chat cannot bloat the row; it goes with the user (AVG).
 */
import { and, eq, sql } from "drizzle-orm";

import type { Audience } from "@/lib/ai/config";
import type { Msg } from "@/lib/ai/runtime/agent";
import type { ShortlistEnvelope } from "@/lib/shortlist-envelope";
import { db } from "@/lib/db/client";
import { aiConversations } from "@/lib/db/schema";

const MAX_MESSAGES = 60;
const MAX_CONTENT_CHARS = 8000;

/** The owner and a planner each have a chat of their own, also on the same computer. */
export type AiSurface = Audience;

export type StoredMsg = {
  role: "user" | "assistant";
  content: string;
  /** The result of an action with its ids: for the model, never for the screen. */
  memo?: string;
  /** Chefs that can be proposed with one click under this answer. */
  shortlist?: ShortlistEnvelope;
};

/** Rows of every age: anything that is not a message of one of the two is left out. */
function readMessages(raw: unknown): StoredMsg[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (m): m is StoredMsg => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string",
  );
}

const own = (userId: string, surface: AiSurface) =>
  and(eq(aiConversations.userId, userId), eq(aiConversations.surface, surface));

export async function loadConversation(
  userId: string,
  surface: AiSurface,
): Promise<{ id: string | null; messages: StoredMsg[] }> {
  const [row] = await db
    .select({ id: aiConversations.id, messages: aiConversations.messages })
    .from(aiConversations)
    .where(own(userId, surface))
    .limit(1);
  return { id: row?.id ?? null, messages: readMessages(row?.messages) };
}

/**
 * Add to the end of somebody's own chat and return all of it. With an id: only when that is
 * still their chat, else null. Without: the chat is started when there is none.
 */
export async function appendMessages(args: {
  userId: string;
  surface: AiSurface;
  conversationId?: string | null;
  messages: StoredMsg[];
}): Promise<{ id: string; messages: StoredMsg[] } | null> {
  const added = args.messages.map((m) => ({ ...m, content: m.content.slice(0, MAX_CONTENT_CHARS) }));
  // One statement, so two tabs that answer at the same moment both keep their message.
  const all = sql`${aiConversations.messages} || ${JSON.stringify(added)}::jsonb`;
  const newest = sql`(
    select jsonb_agg(m order by n) from jsonb_array_elements(${all}) with ordinality as t(m, n)
    where n > jsonb_array_length(${all}) - ${MAX_MESSAGES}
  )`;
  const change = { messages: newest, updatedAt: new Date() };
  const returning = { id: aiConversations.id, messages: aiConversations.messages };
  const [row] = args.conversationId
    ? await db
        .update(aiConversations)
        .set(change)
        .where(and(own(args.userId, args.surface), eq(aiConversations.id, args.conversationId)))
        .returning(returning)
    : await db
        .insert(aiConversations)
        .values({ userId: args.userId, surface: args.surface, messages: added })
        .onConflictDoUpdate({ target: [aiConversations.userId, aiConversations.surface], set: change })
        .returning(returning);
  return row ? { id: row.id, messages: readMessages(row.messages) } : null;
}

/** The record as the model reads it. */
export function toModelMessages(messages: StoredMsg[]): Msg[] {
  return messages.map((m) => ({ role: m.role, content: m.memo ? `${m.content}\n\n${m.memo}` : m.content }));
}

export async function clearConversation(userId: string, surface: AiSurface): Promise<void> {
  await db.delete(aiConversations).where(own(userId, surface));
}
