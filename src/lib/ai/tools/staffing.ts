/**
 * Staffing tools — the assistant's day-to-day ops eyes:
 *  - planner.cockpit   : "wat heeft vandaag mijn aandacht" (intake + urgent queue + top match)
 *  - shifts.suggest_chefs : "welke chefs passen bij deze dienst" (ranked, with reasons)
 * Both read-only, wrapping the existing planner-intel + matching engines.
 */
import { z } from "zod";

import { fromChat } from "@/lib/ai/read-model/facts-in-words";
import { limitField, shiftIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import {
  chefOnShift,
  plannerCockpit,
  suggestChefsForShift,
  shiftMargin,
  matchChefsToRequirement,
} from "@/lib/ai/read-model/staffing";

export const plannerCockpitTool = defineTool({
  name: "planner.cockpit",
  title: "Wat heeft vandaag mijn aandacht",
  description:
    "De werklijst van dit moment: nieuwe intake, geaccepteerde plaatsingen die nog bevestigd moeten worden, open plekken binnen 48 uur en 7 dagen, verzoeken van klanten, en voor de dringendste open diensten welke chefs passen. Voor 'wat heeft vandaag mijn aandacht / wat moet ik oppakken / wat staat er nog open'. Niet voor diensten van een bepaalde klant, chef of datum (shifts.find), een verhaal over gisteren en vandaag (briefing.daily), noodgevallen (escalations.list) of omzet en tariefmarge (business.overview).",
  risk: "read",
  permission: { resource: "planning", action: "read" },
  input: z.object({}),
  run: async () => {
    const data = await plannerCockpit(new Date());
    return {
      data,
      summary: `Intake: ${data.intake.total} nieuw · ${data.acceptedUnconfirmed} te bevestigen · ${data.open48hSlots} open plek(ken) binnen 48u · ${data.open7dCount} dienst(en) open deze week.`,
    };
  },
});

export const shiftsSuggestChefs = defineTool({
  name: "shifts.suggest_chefs",
  title: "Beste chefs voor een dienst",
  description:
    "De best passende chefs voor een dienst die AL in het systeem staat, met score, redenen en waarschuwingen (vakniveau, segment, ervaring, beschikbaarheid, afstand). Voor 'wie past er op dienst X / wie kan er invallen', en met chefId voor één chef: 'kan Sofie op die dienst, en waarom niet'. Daarna stel je iemand voor met placements.propose. Niet als er nog geen dienst is (chefs.match_requirement) of voor wie zich zelf aanmeldde (shifts.interested_chefs).",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({
    shiftId: shiftIdField,
    limit: limitField(10, 5),
    chefId: z.string().optional().describe("Id van één chef, uit chefs.find: dan alles wat voor die chef in de weg staat"),
  }),
  run: async (input, ctx) => {
    if (input.chefId) {
      const one = await chefOnShift(input.shiftId, input.chefId);
      if (!one) throw new Error("deze dienst of deze chef bestaat niet (meer)");
      const remarks = one.letOp.length > 0 ? ` Let op: ${one.letOp.join("; ")}.` : "";
      return {
        data: one,
        summary: one.kan
          ? `${one.chefName} kan op deze dienst.${remarks}`
          : `${one.chefName} kan niet: ${one.staatInDeWeg.join("; ")}.${one.redenHelpt ? " Iemand van kantoor kan dit op de dienstpagina met een reden toch doen." : ""}${remarks}`,
      };
    }
    const found = await suggestChefsForShift(input.shiftId, input.limit ?? 5, fromChat(ctx));
    if (found === null) throw new Error("deze dienst bestaat niet (meer)");
    const { matches, keptOut, aboutClient } = found;
    const names = keptOut.map((chef) => chef.chefName).join(", ");
    return {
      data: { count: matches.length, matches, ...(names && { nietMeerBijDezeKlant: keptOut }), ...(aboutClient && { afsprakenOverDezeKlant: aboutClient }) },
      summary:
        (matches.length === 0
          ? "Geen passende chefs gevonden voor deze dienst."
          : `${matches.length} passende chef(s) gevonden, nog niemand voorgesteld. Beste: ${matches[0]!.chefName} (score ${matches[0]!.score}).`) +
        (names && ` Niet in deze lijst, want niet meer bij deze klant (afspraak van kantoor): ${names}.`) +
        (aboutClient || matches.some((m) => m.afspraken) ? " Waar een aantal afspraken staat, legde kantoor iets vast. Lees dat met memory.list." : ""),
    };
  },
});

export const shiftsMargin = defineTool({
  name: "shifts.margin",
  title: "Marge van een dienst",
  description:
    "Of één dienst geld oplevert: omzet min chefkosten met werkgeverslasten, per chef en in totaal, in euro. Het is een indicatie: reiskosten, no-shows en onbetaalde facturen zitten er niet in, zeg dat erbij als het krap is. Voor 'is dienst X winstgevend'. Niet voor de standaardtarieven (rates.card) of de tariefmarge van een klant (clients.history).",
  risk: "read",
  // As the page of the shift, which shows the same rates.
  permission: { resource: "shifts", action: "write" },
  input: z.object({ shiftId: shiftIdField }),
  run: async (input) => {
    const data = await shiftMargin(input.shiftId);
    if (!data) throw new Error("deze dienst bestaat niet (meer)");
    if (!data.priced) {
      return { data, summary: `${data.shift.client ?? "Dienst"} (${data.shift.role}): nog geen tarieven ingevuld — marge onbekend.` };
    }
    const toneNl: Record<string, string> = { ok: "gezond", low: "laag", negative: "negatief" };
    return {
      data,
      summary: `${data.shift.client ?? "Dienst"} (${data.shift.role}): marge €${data.total.marginEur.toLocaleString("nl-NL")} totaal (€${data.perChef.marginEur}/chef, ${data.basis}) — ${toneNl[data.tone] ?? data.tone}.`,
    };
  },
});

export const chefsMatchRequirement = defineTool({
  name: "chefs.match_requirement",
  title: "Beste chefs voor een omschrijving",
  description:
    "De best passende chefs voor werk dat nog NIET als dienst in het systeem staat, met score, redenen en waarschuwingen. Voor 'wie kan zaterdag invallen in Rotterdam', 'ik zoek een sous-chef voor vrijdag'. In nearMisses staan chefs die op ÉÉN eis afvielen, met die eis: noem ze als er weinig of geen treffers zijn. In notes staat wat niet getoetst kon worden. Niet als de dienst er al is (shifts.suggest_chefs) of als je alleen iemand opzoekt (chefs.find).",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({
    roleNeeded: z
      .enum([
        "keukenhulp", "commis", "chef_de_partie", "sous_chef", "chef_de_cuisine",
        "executive_chef", "patissier", "banqueting", "breakfast", "roomservice",
        "runner", "host", "bediening",
      ])
      .describe("Welk vakniveau er nodig is"),
    date: z.string().optional().describe("De werkdag als JJJJ-MM-DD. Zonder datum telt niet mee wie die dag geblokkeerd of al ingepland is"),
    city: z.string().optional().describe("Plaats waar de chef moet wonen"),
    segment: z.string().optional().describe("Soort zaak, bv. hotel, fine_dining, michelin, banqueting"),
    minExperience: z.number().int().min(0).max(50).optional().describe("Minstens zoveel jaar ervaring"),
    languageRequired: z.string().optional().describe("Taal die de chef moet spreken, bv. Nederlands"),
    maxRateCents: z.number().int().positive().optional().describe("Max uurtarief in centen (€35 = 3500)."),
    skillTags: z.array(z.string()).optional().describe("Vaardigheden; de chef moet er minstens één van hebben"),
    clientId: z
      .string()
      .optional()
      .describe("Id van de klant, uit clients.find. Dan tellen hun favorieten, blokkades en locatie mee"),
    limit: limitField(20, 8),
  }),
  run: async (input) => {
    const { matches, nearMisses, notes } = await matchChefsToRequirement(input);
    if (matches.length === 0) {
      // Never dead-end: say WHICH constraint emptied the list.
      const by = new Map<string, number>();
      for (const n of nearMisses) by.set(n.blockedBy, (by.get(n.blockedBy) ?? 0) + 1);
      const breakdown = [...by.entries()].map(([why, n]) => `${n}× ${why}`).join(" · ");
      return {
        data: { count: 0, matches, nearMisses, notes },
        summary: nearMisses.length
          ? `Geen chef voldoet aan álle eisen. Dichtstbij: ${breakdown}.`
          : "Geen chefs gevonden die aan de voorfilters voldoen.",
      };
    }
    return {
      data: { count: matches.length, matches, nearMisses, notes },
      summary:
        `${matches.length} chef(s) — beste: ${matches[0].chefName} (score ${matches[0].score}).` +
        (nearMisses.length ? ` ${nearMisses.length} vielen op één eis af.` : ""),
    };
  },
});
