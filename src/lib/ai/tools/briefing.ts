/**
 * briefing.daily — the owner's "dagstart" on demand: a recap of yesterday + today's
 * forecast, exactly what the proactive morning push delivers (read-model/briefing.ts),
 * but pulled when Maarten asks. Read-only, no side effects.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { buildDailyBriefing } from "@/lib/ai/read-model/briefing";

export const briefingDaily = defineTool({
  name: "briefing.daily",
  title: "Dagstart",
  description:
    "De dagstart in één verhaal. Gisteren: gedraaide diensten, uren die nog niet rond zijn (hotel moet nog tekenen, chef moet nog indienen) en nieuwe opmerkingen van hotels. Vandaag: geplande diensten en open plekken, uren die op goedkeuring wachten en documenten die binnenkort verlopen. Voor 'geef me mijn dagstart', 'hoe staan we er vanochtend voor', 'wat is er gisteren blijven liggen'. Niet voor de losse werklijst van dit moment (planner.cockpit) of alleen de agenda (agenda.vandaag). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  run: async () => {
    const b = await buildDailyBriefing(new Date());
    return { data: b.data, summary: b.text };
  },
});
