/**
 * risks.scan — proactive intelligence: a forward-looking scan of "wat kan er deze week misgaan",
 * severity-sorted. Read-only. The agent can surface this on demand ("waar moet ik op letten?") and
 * it also feeds the morning dagstart.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { scanRisksForAi } from "@/lib/ai/read-model/risks";

export const risksScan = defineTool({
  name: "risks.scan",
  title: "Risico-radar",
  description:
    "Wat er de KOMENDE dagen mis kan gaan, op ernst (hoog of middel): diensten binnen 7 dagen die nog niet bezet zijn, ingeroosterde chefs met een document dat bijna verloopt, en uren die blijven hangen bij klant of chef. Voor 'waar moet ik deze week op letten / wat zijn de risico's'. Niet voor spoed die nu al speelt (escalations.list) of het gewone werk van vandaag (planner.cockpit). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  run: async () => {
    const { risks, count } = await scanRisksForAi(new Date());
    const high = risks.filter((r) => r.ernst === "hoog").length;
    return {
      data: { count, risks },
      summary:
        count === 0
          ? "Geen opvallende risico's — alles ziet er rustig uit. 👍"
          : `${count} risico('s)${high > 0 ? ` — ⚠ ${high} met hoge urgentie` : ""}: ${risks.map((r) => r.soort).join(", ")}.`,
    };
  },
});
