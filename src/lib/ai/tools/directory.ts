/**
 * Directory read tools — look up specific chefs and clients. No side effects → risk
 * "read", no confirmation. Safe display fields only (the read-model never exposes PII).
 */
import { z } from "zod";

import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { findChefs, findClients, findShifts } from "@/lib/ai/read-model/directory";

export const chefsFind = defineTool({
  name: "chefs.find",
  title: "Chefs opzoeken",
  description:
    "Zoekt chefs op naam of op harde eisen en geeft per chef het id dat andere tools vragen. Alle eisen samen moeten kloppen, dus zet elke eis in zijn eigen veld: 'sous-chef in Utrecht die Nederlands spreekt onder €35' wordt vakniveau=sous_chef, city=Utrecht, language=NL, maxRateCents=3500. Zonder eisen krijg je de best beoordeelde chefs. Gebruik query alleen voor losse tekst (een naam, 'sushi', een hotel waar iemand werkte); die zoekt ook in de interne notities, maar de notitie zelf komt niet mee. In notes staat wat niet gefilterd kon worden: zeg dat er altijd bij. Niet voor de vraag wie er kan werken of invallen (chefs.match_requirement, of shifts.suggest_chefs als de dienst er al is) en niet voor een vage omschrijving (chefs.semantic_search). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    query: z.string().optional().describe("Losse tekst: naam, gerecht, specialiteit of eerder werkadres"),
    city: z.string().optional().describe("Woonplaats van de chef."),
    vakniveau: z
      .enum([
        "keukenhulp", "commis", "chef_de_partie", "sous_chef", "chef_de_cuisine",
        "executive_chef", "patissier", "banqueting", "breakfast", "roomservice",
        "runner", "host", "bediening",
      ])
      .optional()
      .describe("Vakniveau van de chef"),
    segment: z.string().optional().describe("Soort zaak waar de chef ervaring heeft, bv. hotel, fine_dining, michelin, banqueting"),
    skillTags: z.array(z.string()).optional().describe("Vaardigheden; de chef moet er minstens één van hebben"),
    language: z.string().optional().describe('Eén taal, bijv. "NL" of "Engels".'),
    maxRateCents: z.number().int().positive().optional().describe("Max uurtarief in centen (€35 = 3500)."),
    minRating: z.number().min(1).max(5).optional().describe("Laagste gemiddelde beoordeling in sterren"),
    availableOn: z.string().optional().describe("Datum JJJJ-MM-DD. Sluit chefs uit die die dag geblokkeerd hebben."),
    includeInactive: z.boolean().optional().describe("Ook gearchiveerde chefs meenemen. Standaard nee."),
    limit: limitField(25, 10),
  }),
  run: async (input) => {
    const { query, ...rest } = input;
    const { chefs: rows, notes } = await findChefs({ q: query, ...rest });
    const asked = Object.entries(rest).filter(([, v]) =>
      Array.isArray(v) ? v.length > 0 : v !== undefined && v !== "",
    ).length;
    return {
      data: { count: rows.length, chefs: rows, notes },
      summary: rows.length
        ? `${rows.length} chef(s) gevonden.`
        : asked
          ? "Geen chefs die aan álle eisen voldoen — probeer één eis los te laten."
          : "Geen chefs gevonden.",
    };
  },
});

export const clientsFind = defineTool({
  name: "clients.find",
  title: "Klanten opzoeken",
  description:
    "Zoekt klanten op bedrijfsnaam, contactpersoon of stad en geeft per klant het id dat andere tools vragen. Zonder zoekterm: de klanten op naam. Voor 'wie is de contactpersoon bij klant X / welke klanten zitten in Rotterdam'. Niet voor klanten die niet meer boeken (clients.stil) of een vage omschrijving (clients.semantic_search). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({
    query: z.string().optional().describe("Bedrijfsnaam, contactpersoon of stad"),
    limit: limitField(25, 10),
  }),
  run: async (input) => {
    const rows = await findClients({ q: input.query, limit: input.limit });
    return {
      data: { count: rows.length, clients: rows },
      summary: rows.length ? `${rows.length} klant(en) gevonden.` : "Geen klanten gevonden.",
    };
  },
});

export const shiftsFind = defineTool({
  name: "shifts.find",
  title: "Diensten opzoeken",
  description:
    "Zoekt diensten op klantnaam, rol, locatie, stad, status of datum en geeft per dienst het id dat andere tools vragen. Vul bij ELKE datumvraag ('zaterdag', 'volgende week') from en to in; zonder datum krijg je de verste diensten in de toekomst eerst. Niet voor alleen de open plekken van de komende 48 uur (shifts.open_soon) of de bezetting van een hele week (roster.overview). Read-only.",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({
    query: z.string().optional().describe("Klantnaam, rol, locatie of stad"),
    status: z
      .enum(["request", "open", "filled", "completed", "cancelled"])
      .optional()
      .describe("request = aanvraag, open = nog plek, filled = ingevuld, completed = afgerond, cancelled = geannuleerd"),
    from: z.string().date().optional().describe("Eerste dag. Vul die bij elke datumvraag in"),
    to: z.string().date().optional().describe("Laatste dag, die telt mee. Zelfde dag als from = alleen die dag"),
    limit: limitField(25, 10),
  }),
  run: async (input) => {
    const { shifts: rows, totalMatched } = await findShifts({
      q: input.query,
      status: input.status,
      from: input.from,
      to: input.to,
      limit: input.limit,
    });
    return {
      data: { count: rows.length, totalMatched, shifts: rows },
      summary:
        rows.length === 0
          ? "Geen diensten gevonden."
          : totalMatched > rows.length
            ? `${rows.length} van ${totalMatched} diensten getoond — verfijn met from/to of status.`
            : `${rows.length} dienst(en) gevonden.`,
    };
  },
});
