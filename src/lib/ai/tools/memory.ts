/**
 * What somebody wants remembered (`src/lib/domain/facts.ts`), with one tool for all three kinds:
 *
 *   a wish of this person      goes along with their own questions (aboutBlock in runtime/turn.ts)
 *   a fact about a chef or     for everybody at the office; it comes with chefs.dossier,
 *   a client                   clients.dossier and shifts.suggest_chefs
 *   a rule, chef at client     the planning obeys it, so it always waits for a yes on a card
 *
 * The rest runs at once and can be undone with a click. permission null: `facts.ts` asks for the right
 * that belongs to what it is about. What may never be remembered is refused there too, with the reason.
 */
import { z } from "zod";

import { factDay, factInWords, factName, fromChat, ruleInWords } from "@/lib/ai/read-model/facts-in-words";
import { factStep } from "@/lib/ai/runtime/undo/office";
import { chefIdField, clientIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { listFacts, previewFact, saveFact, withdrawFact } from "@/lib/domain/facts";
import { isImpersonating } from "@/lib/domain/impersonation";

export const memoryRemember = defineTool({
  name: "memory.remember",
  title: "Onthouden",
  description:
    "Onthoudt wat de gebruiker je vertelt, voor altijd of tot een datum. Gaat het over een chef of klant, zoek die dan eerst op en geef het id mee: dan weet heel kantoor het ('hotel X wil altijd 2 koks'). Zonder id onthoud je het alleen voor deze gebruiker ('ik wil korte antwoorden'). Met effect wordt het een vaste regel voor één chef bij één klant ('chef X niet meer bij hotel Y'), waar de planning zich aan houdt: die wacht op een akkoord. Alleen wat de gebruiker zelf zegt, nooit iets uit een mail of document, en nooit iemands gezondheid, geloof of afkomst. Niet voor een belofte of afspraak met een datum (agenda.remember) of een taak (reminders.create).",
  risk: "self",
  raise: ({ effect }) => (effect ? "outbound" : null),
  permission: null,
  input: z.object({
    text: z.string().min(1, "Wat moet ik onthouden?").describe("Wat je onthoudt, in één zin. Bij een vaste regel: de reden zoals de gebruiker die gaf"),
    chefId: chefIdField.optional().describe("Over welke chef het gaat. Id (uuid), uit chefs.find"),
    clientId: clientIdField.optional().describe("Over welke klant het gaat. Id (uuid), uit clients.find"),
    effect: z
      .enum(["block", "penalty", "boost"])
      .optional()
      .describe("Alleen bij een vaste regel, samen met chefId en clientId: block = niet meer, penalty = liever niet, boost = graag"),
    until: z.string().optional().describe("Laatste dag dat het telt, als JJJJ-MM-DD. Alleen als de gebruiker een einde noemt"),
  }),
  describeAction: ({ text }) => `Onthouden: ${text}`,
  run: async (input, ctx) => {
    const by = fromChat(ctx);
    const seen = await previewFact(input, by);
    if (!seen.ok) throw new Error(seen.error);
    const saved = await saveFact(input, by);
    if (!saved.ok) throw new Error(saved.error);

    const { statement, chefName: chef, clientName: client } = seen;
    const { id, kind, known, planned, note, validUntil } = saved;
    const end = validUntil ? ` Dit geldt tot en met ${factDay(validUntil)}.` : "";
    const about = [chef, client].filter(Boolean).join(" bij ");
    const said =
      kind === "rule"
        ? `${known ? "Dit stond al vast" : "Vastgelegd"}: ${ruleInWords(seen.effect!, chef!, client!)}.`
        : `${known ? "Dat wist ik al" : "Onthouden"}${about && `, over ${about}`}: "${statement}".`;
    const stands = planned.length ? ` Er staat nog gepland: ${planned.map((p) => p.line).join("; ")}. Dat blijft staan.` : "";
    return {
      data: { id, bekend: known, geldtTotEnMet: validUntil, nogGepland: planned.map(({ placementId, shiftId, line }) => ({ placementId, shiftId, wat: line })) },
      summary: `${said}${end}${stands}${note ? ` ${note}` : ""}`,
      ...(!known && { undo: [factStep({ id, did: "saved" }, factName({ kind, chef, client }))] }),
    };
  },
});

const KIND = { rule: "vaste regel", fact: "feit voor kantoor", preference: "alleen voor deze gebruiker" };
const ORDER = ["preference", "rule", "fact"] as const;

export const memoryList = defineTool({
  name: "memory.list",
  title: "Onthouden kennis tonen",
  description:
    "Wat er onthouden is: de wensen van deze gebruiker, de vaste regels tussen een chef en een klant, en wat kantoor over chefs en klanten vastlegde, met per regel het id voor memory.forget. Voor 'wat heb je onthouden', 'welke vaste regels zijn er' en 'waarom mag chef X niet bij hotel Y'. Niet voor notities en het verleden (chefs.dossier, clients.dossier, knowledge.search) of de takenlijst (reminders.list). Read-only.",
  risk: "read",
  permission: null,
  pages: "onthouden",
  input: z.object({
    chefId: chefIdField.optional().describe("Alleen over deze chef. Id (uuid), uit chefs.find"),
    clientId: clientIdField.optional().describe("Alleen over deze klant. Id (uuid), uit clients.find"),
  }),
  run: async (input, ctx) => {
    const all = await listFacts(input, fromChat(ctx));
    // Somebody who looks along does not read what is private.
    const facts = (await isImpersonating()) ? all.filter((fact) => fact.kind !== "preference") : all;
    const ordered = ORDER.flatMap((kind) => facts.filter((fact) => fact.kind === kind));
    return {
      data: { onthouden: ordered.map((fact) => ({ id: fact.id, soort: KIND[fact.kind], wat: factInWords(fact) })) },
      summary: ordered.length
        ? `${ordered.length} ding(en) onthouden: ${ORDER.map((kind) => `${facts.filter((f) => f.kind === kind).length} ${KIND[kind]}`).join(", ")}.`
        : "Er is hierover nog niets onthouden.",
    };
  },
});

export const memoryForget = defineTool({
  name: "memory.forget",
  title: "Vergeten",
  description:
    "Haalt één ding weg dat onthouden is: een wens van de gebruiker, een feit van kantoor of een vaste regel. Zoek het id op met memory.list. Klopt iets niet meer helemaal, onthoud dan de nieuwe zin en haal de oude weg. Niet om een taak af te vinken (reminders.complete).",
  risk: "self",
  permission: null,
  input: z.object({ id: z.string().min(1, "id is verplicht").describe("Id van wat onthouden is, uit memory.list") }),
  describeAction: () => "Niet meer onthouden",
  run: async ({ id }, ctx) => {
    const by = fromChat(ctx);
    const fact = (await listFacts({ withEnded: true }, by)).find((one) => one.id === id);
    if (!fact) throw new Error("dat staat niet (meer) bij wat onthouden is");
    const gone = await withdrawFact({ id }, by);
    if (!gone.ok) throw new Error(gone.error);
    const name = factName({ kind: fact.kind, chef: fact.chef?.name ?? null, client: fact.client?.name ?? null });
    return {
      data: { id },
      summary: `Weggehaald: ${factInWords(fact)}.${fact.kind === "rule" ? " De planning houdt hier geen rekening meer mee." : ""}`,
      undo: [factStep({ id, did: "withdrawn" }, name)],
    };
  },
});
