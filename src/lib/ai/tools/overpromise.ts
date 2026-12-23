/**
 * CHEF-PR10 — planned-vs-actual + client-overpromise tools (AI audit).
 *
 * Owner-only READ tools that turn the PR-4a clock-out reviews + planned-vs-actual
 * hours into answers: "which hotels overpromise?" and "where did shifts run over
 * this week?". Each wraps a read-model (overpromise.ts / clockout-signals.ts) that
 * returns LABELS, RATES and COUNTS only — never a raw issue note, never sensitive
 * values — so every number is evidence-cited (sample size N). Read-only.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { getOverpromiseByClient } from "@/lib/ai/read-model/overpromise";
import { getClockoutSignals, OVERRUN_THRESHOLD_MIN } from "@/lib/ai/read-model/clockout-signals";
import { formatWorkedMinutes } from "@/lib/hours-labels";

export const clientsOverpromise = defineTool({
  name: "clients.overpromise",
  title: "Klanten die meer beloven dan ze waarmaken",
  description:
    "Klanten bij wie het werk vaak anders is dan afgesproken: diensten die uitlopen, een briefing die niet klopte, gemiste pauzes, chefs die niet terug willen. Per klant een score van 0 tot 100 (hoger is erger) met de percentages en het aantal diensten. Alleen klanten met genoeg diensten waarvan de chef de uren indiende, zonder namen van chefs. Voor 'welke hotels beloven meer dan ze waarmaken / waar willen chefs niet terug'. Niet voor de losse diensten van de laatste dagen (reports.planned_vs_actual). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ windowDays: z.number().int().min(14).max(365).optional().describe("Hoeveel dagen terug. Standaard 90") }),
  run: async (input) => {
    const data = await getOverpromiseByClient(input.windowDays ?? 90);
    const pctStr = (n: number) => `${Math.round(n * 100)}%`;
    const summary =
      data.totalClients === 0
        ? `Geen klanten met genoeg diensten waarvan de uren zijn ingediend (min. ${data.minSample}) in de laatste ${data.windowDays} dagen.`
        : `${data.totalClients} klant(en) gerangschikt op afwijking (${data.windowDays}d): ${data.clients
            .slice(0, 5)
            .map(
              (c) =>
                `${c.company ?? "onbekend"} (score ${c.score}, uitloop ${pctStr(c.overrunRate)}, n=${c.shifts})`,
            )
            .join(", ")}.`;
    const uitleg = `Uitloop = het deel van de diensten dat ${OVERRUN_THRESHOLD_MIN} minuten of meer langer duurde dan gepland, van alle diensten waarvan de chef in deze periode de uren indiende.`;
    return { data: { ...data, uitleg }, summary };
  },
});

export const reportsPlannedVsActual = defineTool({
  name: "reports.planned_vs_actual",
  title: "Gepland vs. werkelijk — uitloop & aandachtspunten",
  description:
    "De diensten die net zijn afgerond en anders liepen dan gepland: uitloop in minuten en wat de chef meldde (niet zoals afgesproken, geen pauze, extra uren, wil niet terug). Per dienst de klant, de chef, geplande en gewerkte tijd, en het shiftId. Voor 'waar liepen de laatste diensten uit'. Niet voor een patroon per klant over maanden (clients.overpromise). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({ windowHours: z.number().int().min(6).max(720).optional().describe("Hoeveel uur terug. Standaard 36") }),
  pages: "items",
  run: async (input) => {
    const digest = await getClockoutSignals(input.windowHours ?? 36);
    // Trim to AVG-safe shape: labels + minute deltas, never the raw issue note.
    const items = digest.attention.map((a) => ({
      clientId: a.clientId,
      company: a.company,
      chefId: a.chefId,
      chef: a.chefName,
      shiftId: a.shiftId,
      placementId: a.placementId,
      plannedMinutes: a.plannedMinutes,
      actualMinutes: a.actualMinutes,
      overrunMinutes: a.overrunMinutes,
      reasons: a.reasons,
      hasNote: !!a.issueNote,
    }));
    const data = {
      windowHours: digest.windowHours,
      totalFinalised: digest.totalFinalised,
      counts: digest.counts,
      items,
    };
    const summary =
      items.length === 0
        ? `Geen afwijkingen bij ${digest.totalFinalised} afgeronde shift(s) in de laatste ${digest.windowHours} uur.`
        : `${items.length} shift(s) met aandachtspunt (${digest.windowHours}u): ${items
            .slice(0, 4)
            .map(
              (i) =>
                `${i.company ?? "een klant"} (${i.reasons[0] ?? `${formatWorkedMinutes(i.overrunMinutes)} uitloop`})`,
            )
            .join(", ")}.`;
    return { data, summary };
  },
});
