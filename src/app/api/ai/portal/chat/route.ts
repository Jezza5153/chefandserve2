/** POST /api/ai/portal/chat: a question from a chef or a client, about their own data only. */
import { answerQuestion } from "@/lib/ai/runtime/turn";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request): Promise<Response> {
  return answerQuestion(req, ["chef", "client"]);
}
