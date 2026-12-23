/**
 * KPI "profitability cockpit" tools (AI audit Wave 1) — owner-only read tools that answer
 * the money/health questions the dashboard already computes but the AI couldn't ask:
 * loss-making clients, unbilled hours, signoff backlog, platform trend, at-risk chefs.
 * Each wraps a read-model in src/lib/ai/read-model/kpi.ts (which reuses tested domain fns).
 */
import { z } from "zod";

import { limitField, silenceField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import {
  atRiskChefs,
  lossMakingClients,
  NO_FIGURES_YET,
  platformKpiTrend,
  signoffBacklog,
  unbilledByClient,
} from "@/lib/ai/read-model/kpi";
import { formatEuro } from "@/lib/hours-labels";

export const clientsLossMaking = defineTool({
  name: "clients.loss_making",
  title: "Verlieslatende klanten",
  description:
    "De klanten met een NEGATIEVE tariefmarge over een periode, dus waar de chefs meer kosten dan de klant betaalt: omzet, tariefmarge in euro en een korte toelichting, het grootste verlies eerst. Voor 'welke klanten kosten me geld'. Niet voor één klant (clients.history) of één dienst (shifts.margin). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ rangeDays: z.number().int().min(7).max(365).optional().describe("Hoeveel dagen terug. Standaard 30") }),
  pages: "clients",
  run: async (input) => {
    const data = await lossMakingClients(input.rangeDays ?? 30);
    const summary =
      data.count === 0
        ? `Geen klanten met een negatieve tariefmarge in de afgelopen ${data.rangeDays} dagen.`
        : `${data.count} klant(en) met een negatieve tariefmarge (${data.rangeDays}d): ${data.clients
            .slice(0, 5)
            .map((c) => `${c.name} (${formatEuro(c.tariefmargeEur * 100)})`)
            .join(", ")}.`;
    return { data, summary };
  },
});

export const invoicingUnbilled = defineTool({
  name: "invoicing.unbilled",
  title: "Nog te factureren",
  description:
    "Wat nog NIET op een factuur staat, per klant: goedgekeurde uren met hun toeslagen, kosten die worden doorbelast (kostenposten) en correcties op uren. Met het aantal diensten, het bedrag in euro zonder btw en de oudste dienst. Een bedrag onder nul is een correctie in het voordeel van de klant. Voor 'hoeveel kan ik nog factureren'. Niet voor facturen die al gemaakt of verstuurd zijn (invoicing.open). Read-only.",
  risk: "read",
  permission: { resource: "invoices", action: "read" },
  input: z.object({}),
  pages: "clients",
  run: async () => {
    const data = await unbilledByClient();
    const summary =
      data.count === 0
        ? "Alles is gefactureerd: er wachten geen goedgekeurde uren, kosten of correcties op een factuur."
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
  pages: "clients",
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
    "Het verloop van omzet, tariefmarge en bezetting over 12 maanden of 13 weken, met een uitschieter van 30% of meer tussen de laatste twee volle maanden of weken. De maand of week die nog loopt staat er apart in: vergelijk die nooit met een volle. Cijfers in het gesprek, geen bestand. Voor 'hoe ontwikkelt mijn omzet zich / wat was de omzet in november'. Niet voor de stand van nu (business.overview), een PDF (reports.business_kpi) of jaren uit het oude systeem (ops.history). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({ bucket: z.enum(["week", "month"]).optional().describe("Per week of per maand (month). Standaard month") }),
  run: async (input) => {
    const data = await platformKpiTrend(input.bucket ?? "month");
    const [full, running] = data.points.slice(-2);
    const money = (p: typeof full) => `omzet ${formatEuro(p.revenueEur * 100)}, tariefmarge ${formatEuro(p.tariefmargeEur * 100)}`;
    const m = data.marginSwing;
    const swing = m ? ` Tariefmarge ${m.direction === "up" ? "+" : "−"}${m.pct}% t.o.v. ${m.prevLabel}.` : "";
    const summary =
      `Laatste volle ${data.bucket === "week" ? "week" : "maand"} (${full.label}): ${money(full)}.${swing}` +
      ` ${running.label} ${running.opmerking === NO_FIGURES_YET ? NO_FIGURES_YET : `loopt nog, tot en met gisteren: ${money(running)}`}.`;
    return { data, summary };
  },
});

export const chefsAtRisk = defineTool({
  name: "chefs.at_risk",
  title: "Chefs met afhaak-risico",
  description:
    "Chefs met minstens 2 afgeronde diensten die 21 dagen of langer niet werkten en niets op de planning hebben: naam, dagen sinds de laatste dienst en aantal diensten. Wie het langst niet werkte staat bovenaan. Voor 'welke goede chefs dreigen af te haken / wie moet ik weer eens bellen'. Niet voor één chef (chefs.trends), chefs zonder enig contact (watchdog.findings) of klanten die stil zijn (clients.stil). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ sort: silenceField("werkte"), limit: limitField(25, 10) }),
  run: async ({ sort = "longest", limit = 10 }) => {
    const data = await atRiskChefs({ sort, limit });
    const summary =
      data.count === 0
        ? "Geen chefs met verhoogd afhaak-risico — iedereen met historie is recent ingezet."
        : `${data.count} chef(s) werkten 21 dagen of langer niet en hebben niets gepland. ${sort === "longest" ? "Het langst stil" : "Het laatst nog aan het werk"}: ${data.chefs
            .slice(0, 5)
            .map((c) => `${c.name} (${c.daysSinceLastShift}d stil)`)
            .join(", ")}.`;
    return { data, summary, lists: [{ field: "chefs", total: data.count }] };
  },
});
