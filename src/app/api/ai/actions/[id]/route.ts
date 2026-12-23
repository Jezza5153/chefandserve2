/**
 * POST /api/ai/actions/[id]: somebody approves or cancels an action the assistant prepared, or
 * changes the text on its card.
 *
 * A person decides here, so nothing about the model matters: not its key, not the budget, not an
 * outage. What is carried out is what the server stored with the card, with the rights the person
 * has at this moment. A yes counts for the card that was on the screen, and `version` says which
 * one that was. `sure` is the second yes, for a card that asks twice. One click takes the action;
 * every later click gets the outcome. During "Bekijk als" a card can only be cancelled.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { MAX_DRAFT_CHARS, MAX_SUBJECT_CHARS } from "@/lib/ai/chat-view";
import { aiEnabled } from "@/lib/ai/config";
import { VIEWING_AS } from "@/lib/ai/runtime/agent";
import { redraft, runApprovedAction } from "@/lib/ai/runtime/assistant";
import { wordsFor } from "@/lib/ai/runtime/card-words";
import { cancelAction, claimAction, finishAction, noteSubjects, openAction, replaceCard, type ActionView } from "@/lib/ai/runtime/store";
import { subjectsIn } from "@/lib/ai/runtime/subjects";
import { afterDecision, chatError, chatView, identify, STILL_BUSY } from "@/lib/ai/runtime/turn";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const GONE = "Deze actie bestaat niet meer.";
const MORE_CHANGED = "Let op: op deze kaart is meer veranderd dan je tekst. Lees hem na voordat je hem goedkeurt.";
const ASKS_TWICE = "Er is niets uitgevoerd: hiervoor is een tweede bevestiging nodig. Ververs de pagina en probeer het opnieuw.";
const version = z.string().min(1).max(100);
const Decision = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("cancel") }).strict(),
  z.object({ decision: z.literal("approve"), version, sure: z.boolean().optional() }).strict(),
  z
    .object({
      decision: z.literal("change"),
      version,
      text: z.string().trim().min(1).max(MAX_DRAFT_CHARS),
      // On one line: it becomes the subject of a mail.
      subject: z.string().trim().min(1).max(MAX_SUBJECT_CHARS).regex(/^[^\r\n]*$/).optional(),
    })
    .strict(),
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const who = await identify();
  if (who instanceof Response) return who;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return chatError(404, GONE);
  const body = Decision.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    const changing = body.error.issues.some(({ path }) => path[0] === "text" || path[0] === "subject");
    return chatError(400, changing ? "Vul een onderwerp en een tekst in, en maak ze niet te lang." : "Kies goedkeuren of annuleren.");
  }
  const wanted = body.data;

  /** It was not taken: somebody decided already (the chat, with what came of it), or it cannot be done yet. */
  const tooLate = async (action: ActionView | null) => {
    if (!action) return chatError(404, GONE);
    if (action.status !== "pending") return NextResponse.json({ ...(await chatView(who)), outcome: action.outcome });
    const other = wanted.decision !== "cancel" && action.version !== wanted.version;
    return chatError(409, other ? "De tekst op deze kaart is intussen aangepast. Lees hem na en keur hem dan goed." : STILL_BUSY);
  };

  if (wanted.decision === "cancel") {
    const { cancelled, view } = await cancelAction(who, id.data);
    return cancelled ? afterDecision(who) : tooLate(view);
  }
  if (who.viewingAs) return chatError(403, `Er is niets uitgevoerd. ${VIEWING_AS}`);

  if (!aiEnabled() || !env.AI_CONFIRM_SECRET) {
    return chatError(503, "De assistent staat uit. Er is niets uitgevoerd.");
  }

  const found = await openAction(who, id.data, wanted.version);
  if (!found.open) return tooLate(found.view);

  if (wanted.decision === "change") {
    const draft = { text: wanted.text, ...(wanted.subject !== undefined && { subject: wanted.subject }) };
    const next = await redraft(who.userId, found.open, draft);
    if (!next.ok) return chatError(422, `${next.error} Er is niets veranderd.`);
    const placed = await replaceCard(who, id.data, wanted.version, next, draft);
    if (!placed.replaced) return tooLate(placed.view);
    return NextResponse.json({ ...(await chatView(who)), ...(next.more && { outcome: MORE_CHANGED }) });
  }

  const { tool, input, card } = found.open;
  if (wordsFor(tool, input, card).sure && !wanted.sure) return chatError(409, ASKS_TWICE);

  const claim = await claimAction(who, id.data, wanted.version);
  if (!claim.claimed) return tooLate(claim.view);

  const { threadId, ...action } = claim.claimed;
  return afterDecision(who, async () => {
    const { ended, ...result } = await runApprovedAction({ userId: who.userId, ...action });
    await finishAction(action.id, ended, result);
    await noteSubjects(threadId, await subjectsIn(result.content));
  });
}
