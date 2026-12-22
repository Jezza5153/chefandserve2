/**
 * Operational read tools — the assistant's wider "eyes" over the live business.
 * All read-only (no confirm), each gated on a real RBAC catalog key.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { getPlannerCockpit } from "@/lib/domain/planner-intel";
import { getLeaderboards } from "@/lib/domain/leaderboards";
import { getIntegrationHealth } from "@/lib/integrations";

export const shiftsOpenSoon = defineTool({
  name: "shifts.open_soon",
  title: "Open diensten binnenkort",
  description:
    "Diensten met open plekken in de komende 48 uur, met het id per dienst, plus het aantal open diensten binnen 7 dagen en het aantal geaccepteerde plaatsingen dat nog bevestigd moet worden. Voor 'wat staat er nog open'. Niet voor een week of maand (roster.overview) of een dienst van een bepaalde klant of datum (shifts.find). Read-only.",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({}),
  run: async () => {
    const c = await getPlannerCockpit();
    const summary =
      c.open48hSlots === 0
        ? `Geen open plekken binnen 48 uur. ${c.open7dCount} open binnen 7 dagen.`
        : `${c.open48hSlots} open plek(ken) binnen 48u over ${c.open48h.length} dienst(en); ${c.open7dCount} open binnen 7 dagen; ${c.acceptedUnconfirmed} geaccepteerd maar niet bevestigd.`;
    return {
      data: {
        open48h: c.open48h,
        open48hSlots: c.open48hSlots,
        open7dCount: c.open7dCount,
        acceptedUnconfirmed: c.acceptedUnconfirmed,
      },
      summary,
    };
  },
});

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
    return { data: lb, summary };
  },
});

export const integrationsHealth = defineTool({
  name: "integrations.health",
  title: "Integratie-gezondheid",
  description:
    "Of de koppelingen naar buiten werken: berichten in de wachtrij, fouten bij het versturen, en hoeveel e-mails de laatste 7 dagen aankwamen of terugkwamen (bounce). Voor 'werken de koppelingen / komen onze mails aan'. Niet voor fouten in het platform zelf (system.health) of één bepaalde mail (email.status). Read-only.",
  risk: "read",
  permission: { resource: "integrations", action: "read" },
  input: z.object({}),
  run: async () => {
    const h = await getIntegrationHealth();
    const healthy = h.outboxFailed === 0 && h.emailBouncesLast7d === 0;
    const summary = healthy
      ? `Alles gezond: ${h.outboxPending} in de outbox-wachtrij, 0 fouten, ${h.emailDeliveredLast7d}/${h.emailTotalLast7d} e-mails afgeleverd (7d).`
      : `Let op — ${h.outboxFailed} outbox-fout(en) en ${h.emailBouncesLast7d} bounce(s) in de afgelopen 7 dagen.`;
    return { data: h, summary };
  },
});
