/**
 * Read tools over the business read-model. No side effects → risk "read", no confirm.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { getBusinessSnapshot } from "@/lib/ai/read-model/business";

export const businessOverview = defineTool({
  name: "business.overview",
  title: "Bedrijfsoverzicht",
  description:
    "Het bedrijf in cijfers van nu: omzet en marge (week, maand en dit jaar), bezetting, actieve chefs en aandachtspunten (open diensten binnen 48 uur, geaccepteerd maar niet bevestigd, intake). Voor 'hoe staan we ervoor', 'hoeveel chefs heb ik', 'wat is de omzet deze maand'. Niet voor het verloop over weken of maanden (reports.platform_kpi), een PDF (reports.business_kpi) of ranglijsten (insights.leaderboards). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  run: async () => {
    const snap = await getBusinessSnapshot();
    return { data: snap, summary: snap.headline };
  },
});
