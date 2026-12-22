/**
 * /api/ai/conversation: somebody's own chat with the assistant. GET loads it, DELETE clears it.
 * Whose chat and which one follows from the login. Only the server writes messages.
 */
import { NextResponse } from "next/server";

import { hasAssistant } from "@/lib/ai/config";
import { clearConversation } from "@/lib/ai/conversation";
import { chatError, chatView, identify, NO_ACCESS } from "@/lib/ai/runtime/turn";
import { cancelOpenActions } from "@/lib/ai/waiting-actions";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

async function visitor() {
  const who = await identify();
  if (who instanceof Response) return who;
  const limit = await checkRateLimit("ai_conversation_user", who.userId).catch(() => null);
  return limit && !limit.ok ? chatError(429, "Dat ging te snel achter elkaar. Probeer het zo opnieuw.") : who;
}

export async function GET(): Promise<Response> {
  const who = await visitor();
  if (who instanceof Response) return who;
  if (!hasAssistant(who.audience)) return chatError(403, NO_ACCESS);
  return NextResponse.json(await chatView(who.userId, who.audience));
}

export async function DELETE(): Promise<Response> {
  const who = await visitor();
  if (who instanceof Response) return who;
  await cancelOpenActions(who.userId, who.audience);
  await clearConversation(who.userId, who.audience);
  return NextResponse.json({ ok: true });
}
