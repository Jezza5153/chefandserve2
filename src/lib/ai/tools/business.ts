/**
 * Read tools over the business read-model. No side effects → risk "read", no confirm.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { getBusinessSnapshot } from "@/lib/ai/read-model/business";
import type { MoneyWindow } from "@/lib/domain/platform-rollups";

const euros = (w: MoneyWindow) => ({ omzetEur: w.revenueCents / 100, tariefmargeEur: w.marginCents / 100 });

export const businessOverview = defineTool({
  name: "business.overview",
  title: "Bedrijfsoverzicht",
  description:
    "Het bedrijf in cijfers van nu: omzet en tariefmarge (de laatste 7 dagen, de laatste 30 dagen en sinds 1 januari, steeds tot en met gisteren), bezetting over de laatste 30 dagen, actieve chefs en aandachtspunten (open diensten binnen 48 uur, geaccepteerd maar niet bevestigd, intake). Voor 'hoe staan we ervoor', 'hoeveel chefs heb ik', 'wat is de omzet'. Niet voor een kalendermaand of het verloop over weken of maanden (reports.platform_kpi), een PDF (reports.business_kpi) of ranglijsten (insights.leaderboards). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  run: async () => {
    const { headline, money, ...snap } = await getBusinessSnapshot();
    const geld = { laatste7Dagen: euros(money.week), laatste30Dagen: euros(money.month), sinds1Januari: euros(money.ytd) };
    return { data: { ...snap, geld }, summary: headline };
  },
});
