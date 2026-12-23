/**
 * Intel tools for the owner assistant — PR-INTEL-P4. The assistant can now reason
 * over the whole intelligence layer: who a chef/klant is, and whether a pairing
 * fits. All READ (no confirmation), owner-gated via chefs.read / clients.read.
 * Wrap the intel read-models — no fabrication, every field observed/captured/
 * Maarten-written. Brain resolves names → ids with chefs.find / clients.find first.
 */
import { z } from "zod";

import { chefIdField, clientIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { chefIntelForAi, clientIntelForAi, matchIntelForAi } from "@/lib/ai/read-model/intel";

export const chefsIntelSnapshot = defineTool({
  name: "chefs.intel_snapshot",
  title: "Chef intel-snapshot",
  description:
    "Het gemeten beeld van één chef: het oordeel dat de eigenaar zelf invulde (best ingezet voor, risico, volgende actie), werkpatronen in dit systeem (drukste dag, dagdeel, rollen), verdiensten per klant, wat hij vaak afwijst en hoe lang geleden hij werkte. Voor 'waar zet ik chef X het best in / waar moet ik op letten voor ik hem bel'. Niet voor de verhalen uit intakes en notities (chefs.dossier): begin daar bij 'vertel me over chef X'. Niet voor zijn hele trackrecord (chefs.work_summary). Read-only, intern.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const data = await chefIntelForAi(input.chefId);
    if (!data) throw new Error("deze chef bestaat niet (meer)");
    const reactivate =
      data.daysSinceLastWorked != null && data.daysSinceLastWorked >= 14
        ? ` — let op: ${data.daysSinceLastWorked} dagen niet gewerkt`
        : "";
    return { data, summary: `Intel-snapshot van de chef opgehaald${reactivate}.` };
  },
});

export const clientsIntelSnapshot = defineTool({
  name: "clients.intel_snapshot",
  title: "Klant intel-snapshot",
  description:
    "Het gemeten beeld van één klant: het oordeel dat de eigenaar zelf invulde (welk type chef past, waar ze echt om geven, verborgen risico, volgende actie), boekingspatronen in dit systeem (drukste dag, rollen) en de vaste chefs. Voor 'wat speelt er bij klant X en wat is de volgende stap'. Niet voor de verhalen, briefings en blokkeerredenen (clients.dossier): begin daar bij 'vertel me over klant X'. Niet voor omzet en tariefmarge (clients.history). Read-only, intern.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ clientId: clientIdField }),
  run: async (input) => {
    const data = await clientIntelForAi(input.clientId);
    if (!data) throw new Error("deze klant bestaat niet (meer)");
    return { data, summary: "Intel-snapshot van de klant opgehaald." };
  },
});

export const matchIntelLookup = defineTool({
  name: "match.intel",
  title: "Match-intel (chef × klant)",
  description:
    "Alles over één chef bij één klant samen: hoe vaak ze samenwerkten en wanneer het laatst, de beoordeling van de klant, favoriet of geblokkeerd, de duimen na de dienst, de notitie van de eigenaar over dit paar, een samenvatting waarom het werkt of mis kan gaan, en van beide kanten het oordeel. Voor 'past chef X bij klant Y'. Niet voor alleen de eerdere diensten en de historie uit het oude systeem (chefs.history_at_client). Read-only, intern.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    chefId: chefIdField,
    clientId: clientIdField,
  }),
  run: async (input) => {
    const data = await matchIntelForAi(input.chefId, input.clientId);
    const flags = `${data.favoriet ? " · favoriet" : ""}${data.geblokkeerd ? " · GEBLOKKEERD" : ""}`;
    return { data, summary: `${data.samengewerkt}× samengewerkt${flags}.` };
  },
});
