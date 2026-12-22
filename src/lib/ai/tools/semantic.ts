/**
 * Semantic search tool (RAG Layer-2, v1) — find chefs by meaning, not exact fields. Wraps
 * the vector retrieval over the embedding-refresh corpus. Read-only; degrades to a clear
 * "niet beschikbaar" message when embeddings aren't available.
 */
import { z } from "zod";

import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { semanticSearchChefs, semanticSearchClients } from "@/lib/ai/read-model/semantic";

export const chefsSemanticSearch = defineTool({
  name: "chefs.semantic_search",
  title: "Chefs zoeken op betekenis",
  description:
    "Zoekt chefs op de betekenis van een omschrijving, zonder dat de woorden letterlijk hoeven te kloppen: 'ervaren sushi-chef die ook events doet', 'iemand zoals chef X'. Werkt alleen als de zoekindex gevuld is; meldt hij dat het niet kan, gebruik dan chefs.find. Niet voor een naam of harde eisen (chefs.find) of voor wie er op een dag kan werken (chefs.match_requirement). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    query: z.string().min(2, "geef een korte omschrijving").describe("Omschrijving in gewone woorden"),
    limit: limitField(15, 8),
  }),
  run: async (input) => {
    const matches = await semanticSearchChefs(input.query, input.limit ?? 8);
    if (matches === null) {
      return {
        data: { available: false },
        summary: "Semantisch zoeken is nu niet beschikbaar (embeddings staan uit of zijn nog niet gegenereerd).",
      };
    }
    return {
      data: { count: matches.length, matches },
      summary:
        matches.length === 0
          ? "Geen semantische matches gevonden (profielen zijn mogelijk nog niet geïndexeerd)."
          : `${matches.length} chef(s) gevonden — beste match: ${matches[0].name} (${Math.round(matches[0].similarity * 100)}%).`,
    };
  },
});

export const clientsSemanticSearch = defineTool({
  name: "clients.semantic_search",
  title: "Klanten zoeken op betekenis",
  description:
    "Zoekt klanten op de betekenis van een omschrijving, zonder dat de woorden letterlijk hoeven te kloppen: 'fine-dining hotels in Amsterdam', 'klanten zoals hotel X'. Werkt alleen als de zoekindex gevuld is; meldt hij dat het niet kan, gebruik dan clients.find. Niet voor een bedrijfsnaam, contactpersoon of stad (clients.find). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({
    query: z.string().min(2, "geef een korte omschrijving").describe("Omschrijving in gewone woorden"),
    limit: limitField(15, 8),
  }),
  run: async (input) => {
    const matches = await semanticSearchClients(input.query, input.limit ?? 8);
    if (matches === null) {
      return {
        data: { available: false },
        summary: "Semantisch zoeken is nu niet beschikbaar (embeddings staan uit of zijn nog niet gegenereerd).",
      };
    }
    return {
      data: { count: matches.length, matches },
      summary:
        matches.length === 0
          ? "Geen semantische matches gevonden."
          : `${matches.length} klant(en) gevonden — beste match: ${matches[0].name} (${Math.round(matches[0].similarity * 100)}%).`,
    };
  },
});
