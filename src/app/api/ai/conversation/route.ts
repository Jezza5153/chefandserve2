/**
 * /api/ai/conversation: somebody's own chat with the assistant. GET loads it, DELETE clears it.
 * Whose chat and which one follows from the login. Only the server writes messages.
 */
import { NextResponse } from "next/server";

import { hasAssistant } from "@/lib/ai/config";
import { clearThread } from "@/lib/ai/runtime/store";
import { chatError, chatView, identify, NO_ACCESS } from "@/lib/ai/runtime/turn";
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
  if (!hasAssistant(who.surface)) return chatError(403, NO_ACCESS);
  return NextResponse.json(await chatView(who), { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(): Promise<Response> {
  const who = await visitor();
  if (who instanceof Response) return who;
  await clearThread(who);
  return NextResponse.json({ ok: true });
}
