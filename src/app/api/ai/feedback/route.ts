/**
 * POST /api/ai/feedback — 👍/👎 on an assistant answer (the learning loop's intake).
 * Any authenticated user (owner/planner/chef/klant — channel derived from the session, never from the
 * body). Rate-limited per user; body text capped in recordAiFeedback. Stores only; no automated
 * behaviour hangs off this. The owner reads it back with feedback.review.
 */
import { NextResponse } from "next/server";

import { audienceOf } from "@/lib/ai/config";
import { recordAiFeedback } from "@/lib/ai/feedback";
import { auth } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const session = await auth();
  if (!session?.user?.id) return new NextResponse("Unauthorized", { status: 401 });
  const channel = audienceOf(session.user);
  if (!channel) return new NextResponse("Forbidden", { status: 403 });

  try {
    const rl = await checkRateLimit("ai_feedback_user", session.user.id);
    if (!rl.ok) return new NextResponse("Too Many Requests", { status: 429 });
  } catch {
    // limiter unavailable → allow
  }

  let body: { verdict?: unknown; question?: unknown; answer?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return new NextResponse("Bad Request", { status: 400 });
  }
  const verdict = body.verdict === "up" || body.verdict === "down" ? body.verdict : null;
  if (!verdict) return new NextResponse("Bad Request", { status: 400 });

  const res = await recordAiFeedback({
    userId: session.user.id,
    channel,
    verdict,
    question: typeof body.question === "string" ? body.question : null,
    answer: typeof body.answer === "string" ? body.answer : null,
  });
  return NextResponse.json({ ok: res.ok });
}
