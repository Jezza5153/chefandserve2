/**
 * placements.reply — post a comment into a placement's thread (the klant hub's source of truth),
 * as the owner. visibility 'client_visible' reaches the klant on their shift page; 'chef_visible'
 * reaches the assigned chef on their placement (audit gap #11 — the AI could message the klant but
 * not the chef); 'internal' is a staff-only note. Wraps sendOfficeMessage, which also tells the
 * reader that there is a message (never placements.notes). Confirm-gated.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { sendOfficeMessage } from "@/lib/domain/comments";
import { newsInWords } from "@/lib/domain/shift-news";

const NOT_PLACED: Record<string, string> = {
  empty: "het bericht is leeg",
  "too-long": "het bericht is te lang (max. 1000 tekens)",
  repeated: "ditzelfde bericht is minder dan twee minuten geleden al geplaatst, het is niet nog een keer verstuurd",
};

export const placementsReply = defineTool({
  name: "placements.reply",
  title: "Reageren bij een plaatsing (klant-hub)",
  description:
    "Plaatst namens Chef & Serve een bericht in de gesprekslijn van één plaatsing. visibility bepaalt wie het leest: de klant op de dienstpagina, de chef bij zijn plaatsing, of alleen kantoor. Voor 'laat het hotel weten dat ... bij de dienst van zaterdag' en 'bericht de chef van deze dienst'. Niet voor een losse mail (email.send_to_client, email.send_to_chef). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    placementId: z.string().min(1, "placementId is verplicht").describe("Id van de plaatsing (uuid), uit shifts.detail"),
    body: z.string().min(1, "bericht mag niet leeg zijn").max(1000, "max. 1000 tekens").describe("Tekst van het bericht"),
    visibility: z
      .enum(["client_visible", "chef_visible", "internal"])
      .optional()
      .describe("Wie het leest: client_visible = de klant, chef_visible = de chef, internal = alleen kantoor. Standaard client_visible"),
  }),
  describeAction: (i) => {
    const v = i.visibility ?? "client_visible";
    const vis = v === "client_visible" ? "ZICHTBAAR VOOR DE KLANT" : v === "chef_visible" ? "ZICHTBAAR VOOR DE CHEF" : "intern (alleen je team)";
    return `Bericht plaatsen bij plaatsing ${i.placementId} (${vis}):\n"${i.body}"`;
  },
  run: async (input, ctx) => {
    const res = await sendOfficeMessage({
      placementId: input.placementId,
      authorUserId: ctx.actor.requestedByUserId,
      visibility: input.visibility ?? "client_visible",
      body: input.body,
    });
    if (!res.ok) {
      throw new Error(NOT_PLACED[res.error] ?? "kon het bericht niet plaatsen");
    }
    const v = input.visibility ?? "client_visible";
    const where =
      v === "client_visible"
        ? " — de klant kan het zien op de dienstpagina"
        : v === "chef_visible"
          ? " — de chef kan het zien bij zijn plaatsing"
          : " (intern)";
    return { data: { id: res.id }, summary: `Bericht geplaatst${where}. ${newsInWords(res.news)}`.trim() };
  },
});
