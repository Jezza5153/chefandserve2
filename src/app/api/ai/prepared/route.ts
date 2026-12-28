/** POST /api/ai/prepared: a line of "Klaar voor jou" becomes a card in the chat. No model is asked. */
import { prepareFromList } from "@/lib/ai/runtime/prepared";

export const dynamic = "force-dynamic";

export const POST = (req: Request): Promise<Response> => prepareFromList(req);
