/**
 * KPI "profitability cockpit" tools (AI audit Wave 1) — owner-only read tools that answer
 * the money/health questions the dashboard already computes but the AI couldn't ask:
 * loss-making clients, unbilled hours, signoff backlog, platform trend, at-risk chefs.
 * Each wraps a read-model in src/lib/ai/read-model/kpi.ts (which reuses tested domain fns).
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import {
  atRiskChefs,
  lossMakingClients,
  platformKpiTrend,
  signoffBacklog,
  unbilledByClient,
} from "@/lib/ai/read-model/kpi";
import { formatEuro } from "@/lib/hours-labels";

export const clientsLossMaking = defineTool({
  name: "clients.loss_making",
  title: "Verlieslatende klanten",
  description:
    "De klanten met een NEGATIEVE marge over een periode: omzet, marge in euro en een korte toelichting, het grootste verlies eerst. Voor 'welke klanten kosten me geld'. Niet voor één klant (clients.history) of één dienst (shifts.margin). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ rangeDays: z.number().int().min(7).max(365).optional().describe("Hoeveel dagen terug. Standaard 30") }),
  run: async (input) => {
    const data = await lossMakingClients(input.rangeDays ?? 30);
    const summary =
      data.count === 0
        ? `Geen verlieslatende klanten in de afgelopen ${data.rangeDays} dagen.`
        : `${data.count} verlieslatende klant(en) (${data.rangeDays}d): ${data.clients
            .slice(0, 5)
            .map((c) => `${c.name} (${formatEuro(c.marginEur * 100)})`)
            .join(", ")}.`;
    return { data, summary };
  },
});

export const invoicingUnbilled = defineTool({
  name: "invoicing.unbilled",
  title: "Nog te factureren uren",
  description:
    "Goedgekeurde uren die nog NIET op een factuur staan, per klant: aantal uren, bedrag in euro zonder btw en de oudste dienst. Voor 'hoeveel kan ik nog factureren'. Niet voor facturen die al gemaakt of verstuurd zijn (invoicing.open). Read-only.",
  risk: "read",
  permission: { resource: "invoices", action: "read" },
  input: z.object({}),
  run: async () => {
    const data = await unbilledByClient();
    const summary =
      data.count === 0
        ? "Alles is gefactureerd — geen openstaande goedgekeurde uren."
        : `${formatEuro(data.totalEur * 100)} te factureren over ${data.count} klant(en): ${data.clients
            .slice(0, 5)
            .map((c) => `${c.name} (${formatEuro(c.amountEur * 100)})`)
            .join(", ")}.`;
    return { data, summary };
  },
});

export const clientsSignoffBacklog = defineTool({
  name: "clients.signoff_backlog",
  title: "Klanten die uren niet aftekenen",
  description:
    "Klanten die uurbriefjes nog niet hebben GETEKEND: het aantal per klant en hoe lang de oudste al wacht, de meeste eerst. Voor 'welke klanten tekenen hun uren niet af'. Niet voor uren die al getekend zijn en op kantoor wachten (hours.list_awaiting_approval). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({}),
  run: async () => {
    const data = await signoffBacklog();
    const summary =
      data.count === 0
        ? "Geen openstaande handtekeningen — alle ingediende uren zijn getekend."
        : `${data.totalPending} uurbriefje(s) wachten op handtekening bij ${data.count} klant(en): ${data.clients
            .slice(0, 5)
            .map((c) => `${c.name} (${c.pending}${c.oldestWaitingDays != null ? `, ${c.oldestWaitingDays}d` : ""})`)
            .join(", ")}.`;
    return { data, summary };
  },
});

export const reportsPlatformKpi = defineTool({
  name: "reports.platform_kpi",
  title: "Platform-KPI trend",
  description:
    "Het verloop van omzet, marge en bezetting over de laatste weken of maanden, met uitschieters van 30% of meer. Cijfers in het gesprek, geen bestand. Voor 'hoe ontwikkelt mijn marge zich / deze maand vergeleken met vorige'. Niet voor de stand van nu (business.overview), een PDF (reports.business_kpi) of jaren uit het oude systeem (ops.history). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({ bucket: z.enum(["week", "month"]).optional().describe("Per week of per maand (month). Standaard month") }),
  run: async (input) => {
    const data = await platformKpiTrend(input.bucket ?? "month");
    const last = data.points[data.points.length - 1];
    const swing = data.marginSwing
      ? ` Marge ${data.marginSwing.direction === "up" ? "+" : "−"}${data.marginSwing.pct}% t.o.v. de vorige ${data.bucket === "week" ? "week" : "maand"}.`
      : "";
    const summary = last
      ? `Laatste ${data.bucket === "week" ? "week" : "maand"} (${last.label}): omzet ${formatEuro(last.revenueEur * 100)}, marge ${formatEuro(last.marginEur * 100)}.${swing}`
      : "Nog geen trenddata beschikbaar.";
    return { data, summary };
  },
});

export const chefsAtRisk = defineTool({
  name: "chefs.at_risk",
  title: "Chefs met afhaak-risico",
  description:
    "Chefs met minstens 2 afgeronde diensten die 21 dagen of langer niet werkten en niets op de planning hebben: naam, dagen sinds de laatste dienst en aantal diensten. Wie het laatst nog werkte staat bovenaan. Voor 'welke goede chefs dreigen af te haken / wie moet ik weer eens bellen'. Niet voor één chef (chefs.trends), chefs zonder enig contact (watchdog.findings) of klanten die stil zijn (clients.stil). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({}),
  run: async () => {
    const data = await atRiskChefs();
    const summary =
      data.count === 0
        ? "Geen chefs met verhoogd afhaak-risico — iedereen met historie is recent ingezet."
        : `${data.count} chef(s) met afhaak-risico: ${data.chefs
            .slice(0, 5)
            .map((c) => `${c.name} (${c.daysSinceLastShift}d stil)`)
            .join(", ")}.`;
    return { data, summary };
  },
});
