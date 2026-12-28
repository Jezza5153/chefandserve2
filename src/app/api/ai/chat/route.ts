/** POST /api/ai/chat: a question from the office, by the owner or a planner. */
import { answerQuestion } from "@/lib/ai/runtime/turn";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request): Promise<Response> {
  return answerQuestion(req, ["owner", "planner"]);
}
