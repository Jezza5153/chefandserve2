/**
 * knowledge.search: everything the office wrote down about chefs and clients, in one search. The same
 * words, order and rights for whoever asks: `src/lib/domain/note-search.ts`. Read-only.
 */
import { z } from "zod";

import { chefIdField, clientIdField, limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { searchNotes } from "@/lib/domain/note-search";
import { formatDutchDay } from "@/lib/dutch-time";

const inWords = (day: string) => formatDutchDay(day, { day: "numeric", month: "long", year: "numeric" });

/** Said whatever was found or not, so it tells nothing about what is there. */
const NOT_CLIENTS = " Notities over klanten heb ik niet doorzocht: die mag je niet bekijken.";
const NOT_CHEFS = " Van chefs heb ik alleen de contactmomenten doorzocht: de notities mag je niet bekijken.";

export const knowledgeSearch = defineTool({
  name: "knowledge.search",
  title: "Doorzoek wat we weten (notities & contact)",
  description:
    "Doorzoekt alle notities tegelijk: over chefs en klanten, contactmomenten, hoe een chef het bij een klant deed en opmerkingen bij plaatsingen. Elk resultaat zegt over wie het gaat en van welke dag het is. Voor 'wat is er afgesproken over ...', 'welke allergieën of wensen kennen we', 'bij wie was er gedoe over parkeren'. Zoekt op woorden, niet op een hele vraag. Geef ook andere woorden voor hetzelfde: allergie, noten, dieet. Vind je niets, zeg dan niet dat het er niet is maar probeer andere woorden. Niet om een chef of klant te VINDEN (chefs.find, clients.find) en niet voor alles wat er over één persoon of zaak staat (chefs.dossier, clients.dossier). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    queries: z
      .array(z.string().min(2, "geef een zoekwoord").max(80, "geef een paar woorden, geen hele tekst"))
      .min(1, "geef minstens één zoekwoord")
      .max(6, "geef hoogstens zes zoekwoorden")
      .describe("Een tot zes zoekwoorden of korte combinaties, elk apart: het woord zelf en andere woorden voor hetzelfde"),
    chefId: chefIdField.optional().describe("Alleen notities over deze chef. Id (uuid), uit chefs.find"),
    clientId: clientIdField.optional().describe("Alleen notities over deze klant. Id (uuid), uit clients.find"),
    limit: limitField(10, 10),
  }),
  run: async ({ queries, chefId, clientId, limit }, ctx) => {
    const rights = ctx.actor.effectivePerms;
    const { hits, more } = await searchNotes({ queries, about: { chefId, clientId }, limit: limit ?? 10 }, rights);
    const left = `${rights.has("chefs.write") ? "" : NOT_CHEFS}${rights.has("clients.read") ? "" : NOT_CLIENTS}`;
    const lists = [{ field: "hits", total: more ? ("meer" as const) : hits.length }];
    const data = {
      count: hits.length,
      more,
      hits: hits.map((hit) => ({ ...hit, datum: hit.datum ? inWords(hit.datum) : "datum onbekend" })),
    };
    if (hits.length === 0) {
      return { data, lists, summary: `Niets gevonden in de notities. Dat betekent niet dat het er niet is: probeer een ander woord.${left}` };
    }
    const newest = hits.flatMap((hit) => hit.datum ?? []).sort().at(-1);
    const found = `${hits.length} ${hits.length === 1 ? "notitie" : "notities"} gevonden`;
    const when = !newest ? ", zonder datum" : hits.length === 1 ? ` van ${inWords(newest)}` : `, de nieuwste van ${inWords(newest)}`;
    return { data, lists, summary: `${found}${when}.${more ? " Er zijn er meer, dit zijn de best passende." : ""}${left}` };
  },
});
