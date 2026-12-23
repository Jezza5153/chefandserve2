/**
 * Demand-forecast tool — forward staffing outlook. "Waar kom ik de komende weken chefs tekort?"
 * Read-only; counts per role + ISO-week, no PII. Wraps buildDemandForecast.
 */
import { z } from "zod";

import { buildDemandForecast } from "@/lib/ai/read-model/demand-forecast";
import { defineTool } from "@/lib/ai/tools/registry";

export const demandForecast = defineTool({
  name: "demand.forecast",
  title: "Vraag & bezetting vooruit",
  description:
    "Waar de KOMENDE WEKEN chefs tekort komen: het aantal open plekken (nodig min bevestigd) over alle afgesproken diensten in de rest van deze week en de weken erna, per week en per rol. Alleen aantallen, geen namen. Voor 'waar kom ik chefs tekort / voor welke rollen moet ik werven'. Niet voor het rooster van één week (roster.overview) of de open diensten van de komende twee dagen (shifts.open_soon). Read-only.",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({ weeks: z.number().int().min(1).max(26).optional().describe("Hoeveel hele weken vooruit, na deze week. Standaard 6") }),
  run: async (input) => {
    const f = await buildDemandForecast(new Date(), input.weeks ?? 6);
    if (f.totalOpen === 0) {
      // "Bezetting is rond 👍" is only true if there is something to fill. With no
      // upcoming shifts at all the same sentence tells the owner everything is fine
      // while the old system is booking 380 diensten a month — a zero that means
      // "not planned here yet" must never be reported as a zero that means "covered".
      const nietsGepland = f.totalShifts === 0;
      return {
        data: { ...f, legeAgenda: nietsGepland },
        summary: nietsGepland
          ? `Er staan de komende ${f.weeks} weken NUL diensten in dit systeem — dat is geen goede bezetting maar een lege agenda. Zeg dat zo, en wijs erop dat de planning voor die periode mogelijk nog in het oude systeem staat (ops.history laat zien wat daar normaal is voor deze periode).`
          : `Geen openstaande plekken in de komende ${f.weeks} weken — alle ${f.totalShifts} geplande diensten zijn bemand. 👍`,
      };
    }
    const top = f.shortfalls
      .slice(0, 5)
      .map((s) => `week ${s.weekNo}: ${s.open}× ${s.role}`)
      .join(", ");
    return {
      data: f,
      summary: `${f.totalOpen} openstaande plek(ken) in de komende ${f.weeks} weken. De eerste: ${top}${f.shortfalls.length > 5 ? " …" : ""}.`,
    };
  },
});
