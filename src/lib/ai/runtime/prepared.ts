/**
 * From the list "Klaar voor jou" to a card in the chat. The browser names a line of the list; which
 * tool it is and for what comes from working the list out again. The chat gets the question and the
 * call written by our own code, so no request goes to a model. From there it is an ordinary card, with
 * the same yes and the same checks.
 */
import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";
import { z } from "zod";

import { aiProvider, hasAssistant } from "@/lib/ai/config";
import { prepareCall, VIEWING_AS } from "@/lib/ai/runtime/agent";
import { appendAnswer, ask, hasOpenCard, noteSubjects, releaseTurn, startTurn, TurnLostError } from "@/lib/ai/runtime/store";
import { subjectsIn } from "@/lib/ai/runtime/subjects";
import { frozenFor } from "@/lib/ai/runtime/system-prompt";
import { toClaudeName } from "@/lib/ai/runtime/tool-definitions";
import { aboutBlock, canApprove, chatError, chatView, identify, NO_ACCESS, STILL_BUSY, toolsFor } from "@/lib/ai/runtime/turn";
import { preparedAction } from "@/lib/domain/prepared-work";
import { env } from "@/lib/env";

const Chosen = z.object({ key: z.string().min(1).max(200) }).strict();
const NOT_THERE = "Dit staat niet meer op je lijst. Ververs de pagina.";
const ONE_WAITS = "Er wacht in het gesprek nog een actie op je antwoord. Kies daar eerst ja of nee.";
const READY = "Dit staat klaar. Kijk het na en keur het goed, of annuleer het.";

export async function prepareFromList(req: Request): Promise<Response> {
  const who = await identify();
  if (who instanceof Response) return who;
  const office = who.surface === "owner" || who.surface === "planner";
  if (!office || !hasAssistant(who.surface)) return chatError(403, NO_ACCESS);
  if (env.AI_PREPARED_ENABLED !== "true") return chatError(404, NOT_THERE);
  if (!canApprove() || !aiProvider()) return chatError(503, "De assistent staat uit. Doe het op de pagina zelf.");
  if (who.viewingAs) return chatError(403, VIEWING_AS);
  const chosen = Chosen.safeParse(await req.json().catch(() => null));
  if (!chosen.success) return chatError(400, "Kies een regel van de lijst.");

  const { actor, registry } = (await toolsFor(who))!; // null is for a portal only
  const line = await preparedAction({ rights: actor.effectivePerms, now: new Date(), key: chosen.data.key });
  if (!line) return chatError(404, NOT_THERE);
  const call = { name: toClaudeName(line.tool), input: line.input };
  const prepared = await prepareCall({ actor, registry, viewingAs: false }, false, call);
  if (!prepared.card) return chatError(409, prepared.refused?.outcome ?? NOT_THERE);
  // A new question takes a card that waits away, and nobody asked for that here.
  if (await hasOpenCard(who)) return chatError(409, ONE_WAITS);

  const turn = await startTurn(who, { provider: aiProvider()!, frozen: frozenFor(who.surface, registry) });
  if (!turn) return chatError(409, STILL_BUSY);
  try {
    await noteSubjects(turn.threadId, await subjectsIn(`${line.key} ${JSON.stringify(prepared.input)}`));
    await ask(turn, { about: await aboutBlock(who, undefined, turn), text: `${line.title} ${line.why} ${line.does}.` });
    const content = [
      { type: "text", text: READY },
      { type: "tool_use", id: `toolu_${randomUUID().replaceAll("-", "")}`, ...call },
    ];
    await appendAnswer(turn, { content, stopReason: "tool_use", usage: [] }, async () => prepared);
  } catch (err) {
    if (err instanceof TurnLostError) return chatError(409, "Het gesprek is intussen gewist of gestopt. Probeer het opnieuw.");
    throw err;
  } finally {
    await releaseTurn(turn);
  }
  return NextResponse.json(await chatView(who));
}
