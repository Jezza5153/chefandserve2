/**
 * escalations.list — the open owner-side spoed-escalaties (P4/P5c). Read-only; surfaces
 * what the dashboard's red banner shows so the assistant can answer "welke spoedsituaties
 * lopen er / wat is urgent nu?". Labels/aggregates only — `reason` is the machine-built
 * Dutch one-liner, never chef free text (P4a guarantees that upstream).
 */
import { z } from "zod";

import { clientsOfShifts } from "@/lib/ai/read-model/ids";
import { defineTool } from "@/lib/ai/tools/registry";
import { emergencyModeEnabled, listOpenEscalations } from "@/lib/domain/emergencies";

const KIND_LABEL: Record<string, string> = {
  chef_cancelled_late: "chef trok zich laat terug",
  unassigned_soon: "binnenkort onbemand",
  unconfirmed_near_start: "niet bevestigd, start nabij",
  chef_signal: "urgent signaal van chef",
};

export const escalationsList = defineTool({
  name: "escalations.list",
  title: "Spoedgevallen en noodgevallen",
  description:
    "De spoedgevallen die nu open staan: een chef die laat afzegt, een dienst die binnenkort onbemand is, een dienst die vlak voor de start nog niet bevestigd is, of een noodsignaal van een chef tijdens de dienst. Voor 'heeft er iemand afgezegd / zijn er noodgevallen'. Geeft het shiftId, zodat je met shifts.suggest_chefs ziet wie kan invallen. Niet voor een klant die een dienst wil afzeggen (clients.shift_requests), het gewone werk van vandaag (planner.cockpit) of wat er later deze week mis kan gaan (risks.scan).",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  pages: "escalations",
  run: async () => {
    const rows = await listOpenEscalations();
    const mode = emergencyModeEnabled();
    if (rows.length === 0) {
      return {
        data: { count: 0, escalations: [], emergencyMode: mode },
        summary: mode
          ? "Geen open spoedsituaties — alles onder controle. 👍"
          : "Geen open spoedsituaties. (Let op: emergency-mode staat uit, dus er wordt nu niet automatisch gedetecteerd.)",
      };
    }
    const clientIds = await clientsOfShifts(rows.map((e) => e.shiftId));
    const escalations = rows.map((e) => ({
      escalationId: e.id,
      soort: KIND_LABEL[e.kind] ?? e.kind,
      reden: e.reason,
      klant: e.companyName,
      clientId: clientIds.get(e.shiftId),
      shiftId: e.shiftId,
      dienstStart: e.shiftStartsAt,
    }));
    return {
      data: { count: rows.length, escalations, emergencyMode: mode },
      summary: `${rows.length} open spoedsituatie${rows.length === 1 ? "" : "s"}: ${rows
        .map((e) => `${e.companyName ?? "klant"} — ${KIND_LABEL[e.kind] ?? e.kind}`)
        .join("; ")}.`,
    };
  },
});
