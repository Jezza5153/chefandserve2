/**
 * feedback.review — the assistant reads its own report card. Surfaces the 👍/👎 feedback
 * (counts + the actual recent downvotes) so the owner can ask "wat ging er mis deze week?"
 * and decide what it should remember (memory.remember) or what has to change in its instructions.
 */
import { z } from "zod";

import { getAiFeedbackSummary } from "@/lib/ai/read-model/ai-feedback-summary";
import { defineTool } from "@/lib/ai/tools/registry";

export const feedbackReview = defineTool({
  name: "feedback.review",
  title: "AI-feedback terugkijken",
  description:
    "Hoe het team de antwoorden van deze assistent beoordeelde (duim omhoog of omlaag): de telling en de laatste vragen die een duim omlaag kregen, met een stukje van het antwoord. Voor 'wat ging er mis in je antwoorden'. Niet voor beoordelingen van chefs (chefs.feedback, ratings.trends). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({ windowDays: z.number().int().min(1).max(120).optional().describe("Hoeveel dagen terug. Standaard 30") }),
  run: async (input) => {
    const s = await getAiFeedbackSummary({ now: new Date(), windowDays: input.windowDays });
    if (s.total === 0) {
      return {
        data: s,
        summary: `Nog geen feedback in de laatste ${s.windowDays} dagen — vraag het team 👍/👎 te gebruiken in de chat.`,
      };
    }
    const pct = Math.round((s.downRate ?? 0) * 100);
    const cases = s.recentDownvotes
      .slice(0, 3)
      .map((d) => `"${d.question.slice(0, 60)}…"`)
      .join("; ");
    return {
      data: s,
      summary: `${s.total} beoordelingen (${s.windowDays}d): ${s.up}× 👍, ${s.down}× 👎 (${pct}%).${
        s.down ? ` Recente 👎: ${cases}. Wil je dat ik hier iets van onthoud?` : " 👍"
      }`,
    };
  },
});
