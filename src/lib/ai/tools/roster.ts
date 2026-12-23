/**
 * Roster overview tool — the assistant's staffing picture. Runs the SAME
 * buildRosterView + rosterAiSummary engine the cockpit screen uses (via the read-model),
 * so the AI's answer matches /admin/business/roster exactly. Read-only.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { loadRosterAiSummary } from "@/lib/ai/read-model/roster";
import { autofillWeek, copyLastWeek } from "@/lib/domain/roster-autofill";
import { publishDraftsForPeriod } from "@/lib/domain/roster-publish";
import { namedRows, passedOverText } from "@/lib/publish-skip-label";
import {
  addDaysToKey,
  amsterdamDayKey,
  getAmsterdamMonthGrid,
  getAmsterdamWeekRange,
} from "@/lib/roster-format";

export const rosterOverview = defineTool({
  name: "roster.overview",
  title: "Bezetting / staffing-overzicht",
  description:
    "De bezetting van één dag, week of maand: open plekken, kritieke diensten, het drukste dagdeel, hotels die aandacht vragen en wat er binnen 48 uur openstaat. Bij 'today' ook hoeveel passende chefs vandaag nog niet ingepland zijn. Dezelfde cijfers als het roosterscherm. Voor 'hoe is de bezetting deze week / hoe ziet het rooster eruit'. Niet voor tekorten per rol over meer weken (demand.forecast), losse diensten van een klant of datum (shifts.find) of de werklijst van vandaag (planner.cockpit). Read-only.",
  risk: "read",
  permission: { resource: "roster", action: "read" },
  input: z.object({
    period: z
      .enum(["today", "this_week", "next_week", "this_month"])
      .optional()
      .describe("today = vandaag, this_week = deze week, next_week = volgende week, this_month = deze maand. Standaard this_week"),
    date: z.string().optional().describe("Eén dag als JJJJ-MM-DD, ook in het verleden. Gaat voor period"),
  }),
  run: async (input, ctx) => {
    const period = input.period ?? "this_week";
    const res = await loadRosterAiSummary({
      period,
      date: input.date,
      userId: ctx.actor.requestedByUserId,
      now: new Date(),
    });
    return {
      data: { period, ...res.facts },
      summary: res.text || "Geen diensten in deze periode.",
    };
  },
});

/** Period → Amsterdam UTC range, mirroring loadRosterAiSummary so publish + overview agree. */
export function periodRange(
  period: "this_week" | "next_week" | "this_month",
  now: Date,
): { startUtc: Date; endUtc: Date; label: string } {
  const todayKey = amsterdamDayKey(now);
  if (period === "this_month") {
    const m = getAmsterdamMonthGrid(todayKey);
    return { startUtc: m.startUtc, endUtc: m.endUtc, label: "deze maand" };
  }
  const anchor = period === "next_week" ? addDaysToKey(todayKey, 7) : todayKey;
  const w = getAmsterdamWeekRange(anchor);
  return {
    startUtc: w.startUtc,
    endUtc: w.endUtc,
    label: period === "next_week" ? "volgende week" : "deze week",
  };
}

export const rosterPublish = defineTool({
  name: "roster.publish",
  title: "Concept-rooster publiceren",
  description:
    "Publiceert alle CONCEPT-plaatsingen van een periode: elke chef krijgt zijn uitnodiging en elke klant ziet de voorgestelde chef. Concepten die niet meer kunnen (chef geblokkeerd op die dag of bij die klant, al een andere dienst, dienst vol) worden overgeslagen en gemeld. Voor 'publiceer het rooster van volgende week'. Niet om het rooster te vullen (roster.autofill, roster.copy_last_week) of één chef voor te stellen (placements.propose). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    period: z
      .enum(["this_week", "next_week", "this_month"])
      .optional()
      .describe("this_week = deze week, next_week = volgende week, this_month = deze maand. Standaard this_week"),
  }),
  describeAction: (input) => {
    const p = input.period ?? "this_week";
    const nl = p === "next_week" ? "volgende week" : p === "this_month" ? "deze maand" : "deze week";
    return `Concept-rooster voor ${nl} publiceren — chefs krijgen een uitnodiging en klanten zien welke chefs zijn voorgesteld.`;
  },
  run: async (input, ctx) => {
    const period = input.period ?? "this_week";
    const { startUtc, endUtc, label } = periodRange(period, new Date());
    const res = await publishDraftsForPeriod({
      startUtc,
      endUtc,
      actorUserId: ctx.actor.requestedByUserId,
    });
    return {
      data: { period, ...res },
      summary:
        res.total === 0
          ? `Geen concepten om te publiceren voor ${label}.`
          : `${res.published} van ${res.total} concept(en) gepubliceerd voor ${label}${res.published > 0 ? " — chefs en klanten zijn bericht" : ""}.` +
            namedRows(res.skipped, "overgeslagen") +
            namedRows(res.warned, "met een let-op"),
    };
  },
});

export const rosterCopyLastWeek = defineTool({
  name: "roster.copy_last_week",
  title: "Kopieer vorige week (concepten)",
  description:
    "Vult open plekken met de chefs van VORIGE week: wie toen bij dezelfde klant, op dezelfde weekdag en in dezelfde rol stond, komt terug als CONCEPT. Niemand krijgt bericht: controleer de concepten op het planbord en publiceer ze met roster.publish. Voor 'zet dezelfde chefs als vorige week neer'. Niet als het systeem zelf de best passende chef moet zoeken (roster.autofill). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    period: z
      .enum(["this_week", "next_week"])
      .optional()
      .describe("De week die gevuld wordt: this_week = deze week, next_week = volgende week. Standaard this_week"),
  }),
  describeAction: (input) => {
    const nl = (input.period ?? "this_week") === "next_week" ? "volgende week" : "deze week";
    return `Rooster van ${nl} vullen met de chefs van de week ervoor (concepten) — nog NIET publiceren; jij controleert ze op het planbord.`;
  },
  run: async (input, ctx) => {
    const period = input.period ?? "this_week";
    const { startUtc, endUtc, label } = periodRange(period, new Date());
    const res = await copyLastWeek({ startUtc, endUtc, actorUserId: ctx.actor.requestedByUserId });
    return {
      data: { period, ...res },
      summary:
        (res.filled === 0
          ? `Niets gekopieerd voor ${label} — geen open plekken, of niemand van vorige week past.`
          : `${res.filled} concept(en) gekopieerd van vorige week op ${res.matchedShifts} dienst(en) voor ${label} (van ${res.openSlotsBefore} open plekken). Controleer op het planbord en publiceer daarna.`) +
        passedOverText(res.passedOver),
    };
  },
});

export const rosterAutofill = defineTool({
  name: "roster.autofill",
  title: "Rooster automatisch vullen (concepten)",
  description:
    "Vult open plekken met de best passende beschikbare chef als CONCEPT, zonder dubbele boekingen en eerlijk verdeeld. Niemand krijgt bericht: controleer de concepten op het planbord en publiceer ze met roster.publish. Voor 'vul het rooster van volgende week'. Niet om dezelfde chefs als vorige week terug te zetten (roster.copy_last_week) of één dienst te vullen (shifts.suggest_chefs). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    period: z
      .enum(["this_week", "next_week", "this_month"])
      .optional()
      .describe("this_week = deze week, next_week = volgende week, this_month = deze maand. Standaard this_week"),
  }),
  describeAction: (input) => {
    const p = input.period ?? "this_week";
    const nl = p === "next_week" ? "volgende week" : p === "this_month" ? "deze maand" : "deze week";
    return `Rooster voor ${nl} automatisch vullen met concepten — nog NIET publiceren; jij controleert ze daarna op het planbord.`;
  },
  run: async (input, ctx) => {
    const period = input.period ?? "this_week";
    const { startUtc, endUtc, label } = periodRange(period, new Date());
    const res = await autofillWeek({ startUtc, endUtc, actorUserId: ctx.actor.requestedByUserId });
    return {
      data: { period, ...res },
      summary:
        (res.filled === 0
          ? `Geen open plekken gevuld voor ${label} (alles vol of geen passende chefs beschikbaar).`
          : `${res.filled} concept(en) toegevoegd op ${res.shiftsTouched} dienst(en) voor ${label} (van ${res.openSlotsBefore} open plekken). Controleer op het planbord en publiceer daarna.`) +
        passedOverText(res.passedOver),
    };
  },
});
