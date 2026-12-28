/**
 * shifts.detail — one shift's full operational picture (read-only). Complements shifts.find
 * (locate) + shifts.suggest_chefs (fill) + hours.detail (one row): this is the "stand van zaken"
 * for a single dienst.
 */
import { z } from "zod";

import { shiftIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { shiftDetailForAi } from "@/lib/ai/read-model/shift-detail";
import { listInterestedChefs } from "@/lib/domain/shift-interests";

export const shiftsDetail = defineTool({
  name: "shifts.detail",
  title: "Dienst in detail",
  description:
    "De volledige stand van één dienst: klant, wanneer, rol, status, bezetting, en het team met per chef de plaatsing, de uren en wat de chef zelf meldde: onderweg, vertraagd, in de buurt. Geeft de id's voor een vervolg: chefId, placementId en hoursId per teamlid. Voor 'wie staat er op dienst X / is iedereen er al / zijn de uren al binnen'. Niet voor de marge (shifts.margin), wie er nog bij kan (shifts.suggest_chefs) of wie zich aanmeldde (shifts.interested_chefs).",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({ shiftId: shiftIdField }),
  run: async (input) => {
    const d = await shiftDetailForAi(input.shiftId);
    if (!d) throw new Error("deze dienst bestaat niet (meer)");
    const summary = `${d.klant}, ${d.wanneer} (${d.rol}) — ${d.status}, bezetting ${d.bezetting}${d.open > 0 ? ` · ⚠ ${d.open} open` : ""}.`;
    const said = d.team.flatMap(({ chef, gemeld }) => (gemeld ? [`${chef}: ${gemeld.at(-1)}`] : []));
    return { data: d, summary: `${summary}${said.length > 0 ? ` Gemeld: ${said.join("; ")}.` : ""}${d.melden ? ` ${d.melden}` : ""}` };
  },
});

export const shiftsInterestedChefs = defineTool({
  name: "shifts.interested_chefs",
  title: "Chefs die zich aanmeldden",
  description:
    "Welke chefs zich in hun portaal ZELF hebben aangemeld voor een open dienst, met sinds wanneer. Voor 'wie wil deze dienst'. Niet voor wie er het best past (shifts.suggest_chefs) of wie er al op staat (shifts.detail).",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({ shiftId: shiftIdField }),
  run: async (input) => {
    const list = await listInterestedChefs(input.shiftId);
    const summary =
      list.length === 0
        ? "Nog geen chefs aangemeld voor deze dienst."
        : `${list.length} chef(s) met interesse: ${list.map((c) => c.name).join(", ")}.`;
    return { data: { count: list.length, chefs: list }, summary };
  },
});
