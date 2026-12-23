/**
 * Operational read tools — the assistant's wider "eyes" over the live business.
 * All read-only (no confirm), each gated on a real RBAC catalog key.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import { getLeaderboards } from "@/lib/domain/leaderboards";

export const insightsLeaderboards = defineTool({
  name: "insights.leaderboards",
  title: "Ranglijsten (chefs & klanten)",
  description:
    "Ranglijsten over een periode, steeds de top 5: chefs die het meest verdienden, het drukst waren, het betrouwbaarst zijn en het hoogst gewaardeerd worden, en de grootste klanten. Voor 'wie zijn mijn beste chefs / wat zijn mijn grootste klanten'. Niet voor één chef of klant (chefs.work_summary, clients.history) of een PDF (reports.chefs, reports.clients). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({ windowDays: z.number().int().min(1).max(365).optional().describe("Hoeveel dagen terug. Standaard 90") }),
  run: async (input) => {
    const lb = await getLeaderboards(input.windowDays ?? 90);
    const top = lb.topEarners[0];
    const summary = top
      ? `Top-chef (${lb.windowDays}d): ${top.name} — ${top.display}. Plus ranglijsten voor drukst, betrouwbaarst en hoogst gewaardeerd.`
      : `Nog geen ranglijst-data over de afgelopen ${lb.windowDays} dagen.`;
    return { data: { ...lb, uitleg: `De grootste klanten zijn die met de meeste omzet. ${DEFINITIONS.revenue}` }, summary };
  },
});
