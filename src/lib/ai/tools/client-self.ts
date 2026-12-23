/**
 * KLANT portal assistant tools — read-only, own-data-only. Same safety model as the chef tools:
 * `permission:null` + `risk:"read"`, every query keyed off `ctx.actor.subject.entityId` (the
 * klant resolved from the session), never a model-supplied id.
 */
import { z } from "zod";

import { shiftIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import type { ToolContext } from "@/lib/ai/types";
import { clientMyShifts, clientMyHours, clientMyRequests, clientMyTemplates } from "@/lib/ai/read-model/client-self";
import { clientShiftDetail } from "@/lib/ai/read-model/client-shift-detail";

function requireClientId(ctx: ToolContext): string {
  if (ctx.actor.subject?.kind !== "client" || !ctx.actor.subject.entityId) {
    throw new Error("Geen gekoppeld klant-profiel.");
  }
  return ctx.actor.subject.entityId;
}

export const clientMyShiftsTool = defineTool({
  name: "onze.diensten",
  title: "Onze diensten",
  description:
    "Jullie geplande diensten: de komende 7 dagen (chef, rol, wanneer, status) plus het aantal bevestigde komende diensten, en de eerstvolgende 20 diensten met hun shiftId, ook als er nog geen chef is. Niet voor het hele team en de uren van één dienst (onze.dienst_detail) of de diensten die elke week terugkomen (onze.vaste_diensten). Read-only, alleen jullie eigen diensten.",
  risk: "read",
  permission: null,
  input: z.object({}),
  run: async (_input, ctx) => {
    const data = await clientMyShifts(requireClientId(ctx));
    return {
      data,
      summary: `${new Set(data.thisWeek.map((r) => r.shiftId)).size} dienst(en) met een chef in de komende 7 dagen · ${data.upcomingConfirmed} bevestigd komend.`,
    };
  },
});

export const clientMyHoursTool = defineTool({
  name: "onze.uren",
  title: "Uren te tekenen",
  description:
    "Uurbriefjes die op jullie akkoord wachten (chef + wanneer), plus de besteding van de afgelopen 30 dagen. Read-only — alleen jullie eigen uren.",
  risk: "read",
  permission: null,
  input: z.object({}),
  run: async (_input, ctx) => {
    const data = await clientMyHours(requireClientId(ctx));
    return {
      data,
      summary: `${data.toSign.length} uurbriefje(s) te tekenen · besteed 30 dagen ${data.spend30dEur}.`,
    };
  },
});

export const clientMyTemplatesTool = defineTool({
  name: "onze.vaste_diensten",
  title: "Onze vaste diensten",
  description:
    "Jullie vaste diensten die steeds terugkomen: rol, aantal en patroon (bijv. 'Elke maandag · 18:00–23:00'). Niet voor de diensten die al op een datum gepland staan (onze.diensten). Read-only, alleen jullie eigen vaste diensten.",
  risk: "read",
  permission: null,
  input: z.object({}),
  run: async (_input, ctx) => {
    const data = await clientMyTemplates(requireClientId(ctx));
    return {
      data,
      summary:
        data.templates.length === 0
          ? "Jullie hebben geen vaste diensten lopen."
          : `${data.templates.length} vaste dienst(en): ${data.templates.map((t) => `${t.role} (${t.pattern})`).join("; ")}.`,
    };
  },
});

export const clientShiftDetailTool = defineTool({
  name: "onze.dienst_detail",
  title: "Dienst-detail",
  description:
    "De volledige stand van ÉÉN van jullie diensten: wanneer, rol, status, bezetting (ingevuld/nodig) en het team (welke chef(s), met plaatsings- en uren-status). Als het bekend is ook het afgesproken tarief en de versie van de algemene voorwaarden per chef, en wat annuleren nu kost. Voor 'wie staat er woensdag op de dienst?', 'is de chef voor zaterdag al bevestigd?', 'welk tarief is afgesproken?' of 'wat kost annuleren?'. Niet voor het overzicht van alle diensten (onze.diensten). Read-only, alleen jullie eigen dienst.",
  risk: "read",
  permission: null,
  input: z.object({ shiftId: shiftIdField.describe("Id van de dienst (uuid), uit onze.diensten") }),
  run: async (input, ctx) => {
    const data = await clientShiftDetail(requireClientId(ctx), input.shiftId);
    if (!data) throw new Error("die dienst bestaat niet of hoort niet bij jullie");
    const who =
      data.team.length === 0
        ? "nog geen chef bevestigd"
        : data.team.map((t) => `${t.chef} (${t.status})`).join(", ");
    return { data, summary: `${data.wanneer} · ${data.rol} · ${data.status} · bezetting ${data.bezetting} · ${who}.` };
  },
});

export const clientMyRequestsTool = defineTool({
  name: "onze.aanvragen",
  title: "Onze aanvragen & feedback",
  description:
    "Openstaande aanvragen die nog op planning wachten, en chefs die op jullie feedback wachten. Read-only — alleen jullie eigen aanvragen.",
  risk: "read",
  permission: null,
  input: z.object({}),
  run: async (_input, ctx) => {
    const data = await clientMyRequests(requireClientId(ctx));
    return {
      data,
      summary: `${data.openRequests.length} openstaande aanvraag(en) · ${data.awaitingFeedback.length} chef(s) wachten op feedback.`,
    };
  },
});
