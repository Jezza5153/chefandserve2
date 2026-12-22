/**
 * knowledge.search — RAG over the internal kennisbank (chef/klant-notities, dienst-
 * omschrijvingen, contactgeschiedenis). Semantic recall on MEANING, mét bron per fragment.
 * Complements the exact-field finders (chefs.find/clients.find) and the per-row semantic
 * search: this one searches the free-text NOTES corpus, not just structured profiles.
 *
 * PII is stripped at index time (redact()), and retrieval is scope+visibility filtered
 * (rag/access.ts). Owner-only caller in V1 → sees all non-superseded chunks. Read-only;
 * degrades to a clear "niet beschikbaar" when embeddings are off / not yet generated.
 */
import { z } from "zod";

import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { searchKnowledgeForOwner } from "@/lib/ai/read-model/knowledge";

export const knowledgeSearch = defineTool({
  name: "knowledge.search",
  title: "Doorzoek wat we weten (notities & contact)",
  description:
    "Doorzoekt alle notities tegelijk: over chefs en klanten, dienstomschrijvingen, afspraken en contactmomenten. Elk resultaat heeft een bron. Zoekt op betekenis als dat kan en anders op het letterlijke woord; het antwoord zegt welke van de twee het was. Voor 'wat is er afgesproken over ...', 'welke allergieën of wensen kennen we'. Niet om een chef of klant te VINDEN (chefs.find, clients.find) en niet als je al weet over wie het gaat (chefs.dossier, clients.dossier). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    query: z.string().min(2, "geef een zoekterm of korte omschrijving").describe("Een zoekwoord of korte omschrijving"),
    limit: limitField(20, 12),
  }),
  run: async (input, ctx) => {
    // The keyword fallback reads the source tables directly, so it must respect the
    // caller's OWN ceiling: a planner holds chefs.read but not always clients.read, and
    // this tool's single `permission` gate cannot express that difference.
    const perms = ctx.actor.effectivePerms;
    const result = await searchKnowledgeForOwner(input.query, input.limit ?? 12, {
      chefs: perms.has("chefs.read"),
      clients: perms.has("clients.read"),
    });
    if (!result.available) {
      return {
        data: { available: false },
        summary:
          "Kennisbank-zoeken is nu niet beschikbaar (embeddings staan uit of de notities zijn nog niet geïndexeerd) en ook op trefwoord vond ik niets.",
      };
    }
    if (result.count === 0) {
      return {
        data: { available: true, count: 0, hits: [], via: result.via },
        summary: `Niets gevonden in de kennisbank voor "${input.query}".`,
      };
    }
    const top = result.hits[0]!;
    // Say WHICH path answered: on the keyword path there is no meaning-matching, so a
    // synonym ("auto" vs "vervoer") can miss — Maarten must be able to weigh that.
    if (result.via === "trefwoord") {
      return {
        data: result,
        summary: `${result.count} fragment(en) gevonden op trefwoord (semantisch zoeken staat uit of vond niets) — eerste: ${top.sourceLabel}. Let op: dit matcht op de letterlijke term, niet op betekenis; probeer een synoniem als je iets mist.`,
      };
    }
    return {
      data: result,
      summary: `${result.count} fragment(en) gevonden — beste match: ${top.sourceLabel} (${top.similarityPct}%).`,
    };
  },
});
