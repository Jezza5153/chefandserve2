/**
 * POST /api/ai/stop: somebody stops the answer that is being made in their own chat. Gives back the
 * chat once nothing of that answer runs any more, so with what was already done.
 */
import { NextResponse } from "next/server";

import { stopTurn } from "@/lib/ai/runtime/store";
import { chatView, identify } from "@/lib/ai/runtime/turn";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(): Promise<Response> {
  const who = await identify();
  if (who instanceof Response) return who;
  await stopTurn(who);
  return NextResponse.json(await chatView(who));
}
