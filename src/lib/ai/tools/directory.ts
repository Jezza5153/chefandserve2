/**
 * Directory read tools — look up specific chefs and clients. No side effects → risk
 * "read", no confirmation. Safe display fields only (the read-model never exposes PII).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { chefIdField, clientIdField, limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { findChefs, findClients, findShifts, type NameGuess } from "@/lib/ai/read-model/directory";
import { db } from "@/lib/db/client";
import { chefs, clients, clientStatusEnum, segmentEnum } from "@/lib/db/schema";
import { CLIENT_TYPE_OPTIONS } from "@/lib/domain/client-taxonomy";

const STATUS = {
  onboarding: "in onboarding",
  prospect: "prospect",
  active: "actief",
  paused: "gepauzeerd",
  inactive: "inactief",
  archived: "gearchiveerd",
};

const oneOf = new Intl.ListFormat("nl", { type: "disjunction" });

/**
 * Nobody has this name, but some names look like it. The assistant asks, and gets no id: a chef or
 * client that was only guessed cannot be opened, mailed or planned.
 */
function askBack(who: "chef" | "klant", guesses: NameGuess<keyof typeof STATUS>[], filtered: boolean) {
  const gone = (status: keyof typeof STATUS) => status === "inactive" || status === "archived";
  const city = (g: (typeof guesses)[number]) => (g.city && guesses.some((o) => o !== g && o.name === g.name) ? ` uit ${g.city}` : "");
  const names = guesses.map((g) => `${g.name}${city(g)}${gone(g.status) ? ` (${STATUS[g.status]})` : ""}`);
  return {
    data: { count: 0, bedoel_je: guesses.map((g) => ({ naam: g.name, stad: g.city, status: STATUS[g.status] })) },
    summary: `Geen ${who} gevonden met die naam${filtered ? " en deze eisen" : ""}. Bedoel je ${oneOf.format(names)}?`,
  };
}

/** Who the guessed names belong to, so the chat is found when one of them wants to be forgotten. */
async function whoIsGuessed(table: typeof chefs | typeof clients, guesses: { name: string }[]): Promise<string[]> {
  const name = table === chefs ? chefs.fullName : clients.companyName;
  const names = guesses.map((guess) => guess.name);
  const rows = await db.select({ id: table.id }).from(table).where(and(inArray(name, names), isNull(table.deletedAt)));
  return rows.map(({ id }) => id);
}

/** Said with every search, found or not, so it tells nothing about what is there. */
const NOT_THE_NOTES = "In de notities over chefs heb ik niet gezocht: die mag je niet bekijken.";

const TRY_AGAIN = "Dat betekent niet dat die er niet is: probeer een deel van de naam of een ander woord.";

export const chefsFind = defineTool({
  name: "chefs.find",
  title: "Chefs opzoeken",
  description:
    "Zoekt chefs op naam of op harde eisen en geeft per chef het id dat andere tools vragen. Alle eisen samen moeten kloppen, dus zet elke eis in zijn eigen veld: 'sous-chef in Utrecht die Nederlands spreekt onder €35' wordt vakniveau=sous_chef, city=Utrecht, language=NL, maxRateCents=3500. Zonder eisen krijg je de best beoordeelde chefs. Gebruik query alleen voor losse tekst (een naam, 'sushi', een hotel waar iemand werkte); die zoekt ook in de interne notities, maar de notitie zelf komt niet mee. In notes staat wat niet gefilterd kon worden: zeg dat er altijd bij. Staat er bedoel_je in het antwoord, dan is niemand gevonden: vraag wie bedoeld is en zet niets klaar. Niet voor de vraag wie er kan werken of invallen (chefs.match_requirement, of shifts.suggest_chefs als de dienst er al is). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    query: z.string().optional().describe("Losse tekst: (een deel van) de naam, gerecht, specialiteit of eerder werkadres. Elk woord moet kloppen"),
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
    includeInactive: z.boolean().optional().describe("Ook chefs die gepauzeerd, inactief of gearchiveerd zijn. Standaard nee."),
    limit: limitField(25, 10),
  }),
  run: async (input, ctx) => {
    const { query, limit, includeInactive, ...demands } = input;
    const withoutNotes = !ctx.actor.effectivePerms.has("chefs.write");
    const { chefs: rows, totalMatched, notes, guesses, elsewhere } = await findChefs({ q: query, withoutNotes, limit, includeInactive, ...demands });
    if (withoutNotes && query?.trim()) notes.push(NOT_THE_NOTES);
    const asked = Object.values(demands).some((v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== ""));
    if (guesses.length) {
      const hidden = !includeInactive && guesses.some((g) => g.status !== "active" && g.status !== "onboarding");
      if (hidden) notes.push("Een chef die gepauzeerd, inactief of gearchiveerd is, vind je met includeInactive.");
      const { data, summary } = askBack("chef", guesses, asked);
      return { data: { ...data, notes }, summary, about: await whoIsGuessed(chefs, guesses) };
    }
    const looked = includeInactive ? "" : " Ik zocht alleen bij chefs die actief of in onboarding zijn.";
    return {
      data: { count: rows.length, totalMatched, chefs: rows, notes },
      lists: [{ field: "chefs", total: totalMatched }],
      summary: rows.length
        ? `${totalMatched} chef(s) gevonden${elsewhere ? `, op tekst in het profiel${withoutNotes ? "" : " of de notities"} en niet op naam` : ""}${totalMatched > rows.length ? `, dit zijn de eerste ${rows.length}` : ""}.`
        : asked
          ? `Geen chefs die aan álle eisen voldoen — probeer één eis los te laten.${looked}`
          : `Geen chef gevonden. ${TRY_AGAIN}${looked}`,
    };
  },
});

const CLIENT_TYPES = CLIENT_TYPE_OPTIONS.map((type) => type.value) as [string, ...string[]];

export const clientsFind = defineTool({
  name: "clients.find",
  title: "Klanten opzoeken",
  description:
    "Zoekt klanten op naam, contactpersoon of stad en op soort zaak, en geeft per klant het id dat andere tools vragen. Zonder zoekterm of eis: de klanten op naam. Voor 'wie is de contactpersoon bij klant X', 'welke klanten zitten in Rotterdam', 'welke fine dining hotels hebben we'. Staat er bedoel_je in het antwoord, dan is niemand gevonden: vraag wie bedoeld is en zet niets klaar. Niet voor klanten die niet meer boeken (clients.stil). Read-only.",
  risk: "read",
  // As the page where a shift is made: who plans picks a client there. See `nameOnly`.
  permission: { resource: "shifts", action: "read" },
  input: z.object({
    query: z.string().optional().describe("(Een deel van) de bedrijfsnaam, contactpersoon of stad. Elk woord moet kloppen"),
    segment: z.enum(segmentEnum.enumValues).optional().describe("Soort keuken of werk"),
    clientType: z.enum(CLIENT_TYPES).optional().describe("Soort bedrijf"),
    status: z
      .enum(clientStatusEnum.enumValues)
      .optional()
      .describe("prospect = nog geen dienst gehad, active = actief, paused = boekt nu niet, archived = gearchiveerd"),
    limit: limitField(25, 10),
  }),
  run: async ({ query, limit, ...demands }, ctx) => {
    const nameOnly = !ctx.actor.effectivePerms.has("clients.read");
    const asked = Object.values(demands).some(Boolean);
    if (nameOnly && asked) throw new Error("klanten zoek je hier alleen op naam of plaats, meer mag je van een klant niet bekijken");
    const { clients: rows, totalMatched, guesses } = await findClients({ q: query, limit, nameOnly, ...demands });
    if (guesses.length) return { ...askBack("klant", guesses, asked), about: await whoIsGuessed(clients, guesses) };
    return {
      data: { count: rows.length, totalMatched, clients: rows },
      lists: [{ field: "clients", total: totalMatched }],
      summary: rows.length
        ? `${totalMatched} klant(en) gevonden${totalMatched > rows.length ? `, dit zijn de eerste ${rows.length}` : ""}.${nameOnly ? " Van een klant mag je alleen de naam en de plaats zien." : ""}`
        : asked
          ? "Geen klanten die aan álle eisen voldoen. Misschien is de soort niet ingevuld: probeer één eis los te laten."
          : `Geen klant gevonden. ${TRY_AGAIN}`,
    };
  },
});

export const shiftsFind = defineTool({
  name: "shifts.find",
  title: "Diensten opzoeken",
  description:
    "Zoekt diensten op klantnaam, rol, locatie, stad, status of datum en geeft per dienst het id dat andere tools vragen. Met een chefId de diensten waar die chef op staat of voor gevraagd is, met hoe het ervoor staat: voor 'welke diensten heeft chef X volgende week'. Vul bij ELKE datumvraag ('zaterdag', 'volgende week') from en to in; zonder datum krijg je de verste diensten in de toekomst eerst. Niet voor alleen de open plekken van de komende 48 uur (planner.cockpit) of de bezetting van een hele week (roster.overview). Read-only.",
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
    chefId: chefIdField.optional().describe("Alleen de diensten van deze chef. Id (uuid), uit chefs.find"),
    clientId: clientIdField.optional().describe("Alleen de diensten van deze klant. Id (uuid), uit clients.find"),
    limit: limitField(25, 10),
  }),
  run: async ({ query, ...input }) => {
    const [chef] = input.chefId
      ? await db.select({ name: chefs.fullName }).from(chefs).where(and(eq(chefs.id, input.chefId), isNull(chefs.deletedAt)))
      : [];
    if (input.chefId && !chef) throw new Error("deze chef bestaat niet (meer)");
    const { shifts: rows, totalMatched } = await findShifts({ q: query, ...input });
    const found = `${totalMatched} ${totalMatched === 1 ? "dienst" : "diensten"}`;
    const whose = chef ? ` van ${chef.name}` : "";
    const states = [...new Set(rows.flatMap((row) => row.chefStatus ?? []))];
    const split = states.map((state) => `${rows.filter((row) => row.chefStatus === state).length} ${state}`).join(", ");
    return {
      data: { count: rows.length, totalMatched, shifts: rows },
      lists: [{ field: "shifts", total: totalMatched }],
      summary:
        rows.length === 0
          ? `Geen diensten${whose} gevonden.`
          : totalMatched > rows.length
            ? `${found}${whose} gevonden, dit zijn er ${rows.length}. Verfijn met from en to of met status.`
            : `${found}${whose} gevonden${split ? `: ${split}` : ""}.`,
    };
  },
});
