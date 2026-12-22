/**
 * POST /api/ai/actions/[id]: somebody approves or cancels an action the assistant prepared.
 *
 * A person decides here, so nothing about the model matters: not its key, not the budget, not an
 * outage. What is carried out is what the server stored with the card, with the rights the person
 * has at this moment. One click takes the action; every later click gets the outcome.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { aiConfirmSecret, aiEnabled } from "@/lib/ai/config";
import { appendMessages, type StoredMsg } from "@/lib/ai/conversation";
import { runApprovedAction } from "@/lib/ai/runtime/assistant";
import { actionMemo, chatError, chatView, identify } from "@/lib/ai/runtime/turn";
import { cancelAction, claimAction, finishAction, UNSURE, type ActionView } from "@/lib/ai/waiting-actions";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const Decision = z.object({ decision: z.enum(["approve", "cancel"]) }).strict();

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const who = await identify();
  if (who instanceof Response) return who;
  const { userId, audience } = who;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return chatError(404, "Deze actie bestaat niet meer.");
  const body = Decision.safeParse(await req.json().catch(() => null));
  if (!body.success) return chatError(400, "Kies goedkeuren of annuleren.");

  /** The chat after this click. `outcome` only when somebody had already decided. */
  const reply = async (outcome?: string | null) =>
    NextResponse.json({ ...(await chatView(userId, audience)), ...(outcome ? { outcome } : {}) });
  const tooLate = (action: ActionView | null) =>
    action ? reply(action.outcome) : chatError(404, "Deze actie bestaat niet meer.");
  const tell = (message: Omit<StoredMsg, "role">) =>
    appendMessages({ userId, surface: audience, messages: [{ role: "assistant", ...message }] });

  if (body.data.decision === "cancel") {
    const { cancelled, view } = await cancelAction(userId, audience, id.data);
    if (!cancelled || !view) return tooLate(view);
    await tell({ content: `Geannuleerd: ${view.card.title}. Er is niets uitgevoerd.` });
    return reply();
  }

  if (!aiEnabled() || !env.AI_CONFIRM_SECRET) {
    return chatError(503, "De assistent staat uit. Er is niets uitgevoerd.");
  }
  const claim = await claimAction(userId, audience, id.data);
  if (!claim.claimed) return tooLate(claim.view);

  const { tool, input, card } = claim.claimed;
  const result = await runApprovedAction({
    userId,
    channel: "dashboard",
    tool,
    input,
    card,
    confirmSecret: aiConfirmSecret(),
  }).catch((err: unknown) => {
    console.error(`[ai] approved ${tool} failed:`, err instanceof Error ? err.message : err);
    return { status: "error", error: `${card.title}: ${UNSURE}` } as const;
  });
  const done = result.status === "ok";
  const outcome = done ? result.summary : result.status === "denied" ? result.reason : result.status === "error" ? result.error : UNSURE;
  await finishAction(userId, id.data, done ? "done" : "failed", outcome);
  await tell({
    content: outcome,
    memo: actionMemo(done ? "Goedgekeurd en uitgevoerd" : "Goedgekeurd, maar niet gelukt", tool, input, result),
  });
  return reply();
}
