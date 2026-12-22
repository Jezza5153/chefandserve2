/**
 * Actions the assistant has prepared and a person still has to decide about.
 *
 * Each one is a row of its own in `ai_conversations`, with surface "action:<id>" and the action in
 * `messages`. So the record of what was proposed, decided and done lives on the server, belongs to
 * one user in one chat, and goes when that user goes. Every change of state is one atomic UPDATE on
 * the state it expects: whoever comes second changes nothing and gets to see the outcome.
 */
import { randomUUID } from "node:crypto";

import { and, asc, eq, like, lt, or, sql } from "drizzle-orm";

import type { AiSurface } from "@/lib/ai/conversation";
import type { ActionCard } from "@/lib/ai/runtime/action-card";
import { db } from "@/lib/db/client";
import { aiConversations } from "@/lib/db/schema";

/** After two hours the facts on the card may be old: then the assistant has to look again. */
const VALID_MS = 2 * 60 * 60_000;
/** Longer than a request can last. Still running after this: nobody knows how it ended. */
const LOST_AFTER_MS = 6 * 60_000;
const KEEP_DAYS = 30;

type Status = "pending" | "running" | "done" | "failed" | "cancelled";

type StoredAction = {
  /** The chat it was prepared in. */
  surface: AiSurface;
  tool: string;
  input: unknown;
  card: ActionCard;
  status: Status;
  /** What came of it, for the person. */
  outcome?: string;
  expiresAt: number;
  startedAt?: number;
};

/** What the screen gets: never the tool, its input or its result. */
export type ActionView = {
  id: string;
  /** unknown: it was started and never reported back. */
  status: Status | "expired" | "unknown";
  card: ActionCard;
  outcome: string | null;
};

export const UNSURE = "Het is niet zeker of dit gelukt is. Controleer het eerst voordat je het opnieuw doet.";

const OUTCOME: Partial<Record<ActionView["status"], string>> = {
  running: "Dit wordt nu uitgevoerd.",
  cancelled: "Niet uitgevoerd: geannuleerd.",
  expired: "Niet uitgevoerd: dit stond te lang klaar. Vraag de assistent het opnieuw klaar te zetten.",
  unknown: UNSURE,
};

function view(id: string, a: StoredAction, now = Date.now()): ActionView {
  const status =
    a.status === "pending" && a.expiresAt <= now
      ? "expired"
      : a.status === "running" && (a.startedAt ?? 0) + LOST_AFTER_MS <= now
        ? "unknown"
        : a.status;
  return { id, status, card: a.card, outcome: a.outcome ?? OUTCOME[status] ?? null };
}

const actionsOf = (userId: string) =>
  and(eq(aiConversations.userId, userId), like(aiConversations.surface, "action:%"));
const actionsIn = (userId: string, surface: AiSurface) =>
  and(actionsOf(userId), sql`${aiConversations.messages} ->> 'surface' = ${surface}`);
const hasStatus = (status: Status) => sql`${aiConversations.messages} ->> 'status' = ${status}`;
const inTime = (now: number) => sql`(${aiConversations.messages} ->> 'expiresAt')::bigint > ${now}`;
const change = (patch: Partial<StoredAction>) => ({
  messages: sql`${aiConversations.messages} || ${JSON.stringify(patch)}::jsonb`,
  updatedAt: new Date(),
});

export async function addWaitingAction(
  userId: string,
  action: Pick<StoredAction, "surface" | "tool" | "input" | "card">,
): Promise<ActionView> {
  const id = randomUUID();
  const stored: StoredAction = { ...action, status: "pending", expiresAt: Date.now() + VALID_MS };
  await db.insert(aiConversations).values({ id, userId, surface: `action:${id}`, messages: stored });
  await db
    .delete(aiConversations)
    .where(and(actionsOf(userId), lt(aiConversations.updatedAt, new Date(Date.now() - KEEP_DAYS * 86_400_000))));
  return view(id, stored);
}

async function load(userId: string, surface: AiSurface, id: string): Promise<ActionView | null> {
  const [row] = await db
    .select({ action: aiConversations.messages })
    .from(aiConversations)
    .where(and(actionsIn(userId, surface), eq(aiConversations.id, id)))
    .limit(1);
  return row ? view(id, row.action as StoredAction) : null;
}

/** Is there anything this person can still approve or cancel? */
export async function hasWaitingAction(userId: string, surface: AiSurface): Promise<boolean> {
  const rows = await db
    .select({ id: aiConversations.id })
    .from(aiConversations)
    .where(and(actionsIn(userId, surface), hasStatus("pending"), inTime(Date.now())))
    .limit(1);
  return rows.length > 0;
}

/** The actions of one chat that still need a decision or are being carried out. */
export async function openActions(userId: string, surface: AiSurface): Promise<ActionView[]> {
  const rows = await db
    .select({ id: aiConversations.id, action: aiConversations.messages })
    .from(aiConversations)
    .where(and(actionsIn(userId, surface), inTime(Date.now()), or(hasStatus("pending"), hasStatus("running"))))
    .orderBy(asc(aiConversations.createdAt));
  return rows.map((r) => view(r.id, r.action as StoredAction));
}

/** Take the action to carry it out. Only one caller gets it; the others get how it stands. */
export async function claimAction(
  userId: string,
  surface: AiSurface,
  id: string,
): Promise<{ claimed: StoredAction } | { claimed: null; view: ActionView | null }> {
  const now = Date.now();
  const [row] = await db
    .update(aiConversations)
    .set(change({ status: "running", startedAt: now }))
    .where(and(actionsIn(userId, surface), eq(aiConversations.id, id), hasStatus("pending"), inTime(now)))
    .returning({ action: aiConversations.messages });
  return row ? { claimed: row.action as StoredAction } : { claimed: null, view: await load(userId, surface, id) };
}

export async function finishAction(userId: string, id: string, status: "done" | "failed", outcome: string): Promise<void> {
  await db
    .update(aiConversations)
    .set(change({ status, outcome }))
    .where(and(actionsOf(userId), eq(aiConversations.id, id), hasStatus("running")));
}

/** Cancel one action. `cancelled` is false when it was already decided. */
export async function cancelAction(
  userId: string,
  surface: AiSurface,
  id: string,
): Promise<{ cancelled: boolean; view: ActionView | null }> {
  const rows = await db
    .update(aiConversations)
    .set(change({ status: "cancelled" }))
    .where(and(actionsIn(userId, surface), eq(aiConversations.id, id), hasStatus("pending"), inTime(Date.now())))
    .returning({ id: aiConversations.id });
  return { cancelled: rows.length > 0, view: await load(userId, surface, id) };
}

/** Somebody asks something else, or clears the chat: what was waiting there is off. */
export async function cancelOpenActions(userId: string, surface: AiSurface): Promise<ActionCard[]> {
  const rows = await db
    .update(aiConversations)
    .set(change({ status: "cancelled" }))
    .where(and(actionsIn(userId, surface), hasStatus("pending"), inTime(Date.now())))
    .returning({ action: aiConversations.messages });
  return rows.map((r) => (r.action as StoredAction).card);
}
