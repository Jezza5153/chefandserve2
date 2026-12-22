/**
 * chefs.history_at_client — the track record of one chef at one client, for the placement
 * decision. Owner-only (ratings are internal V1; the chef/klant PAs don't get this tool).
 */
import { z } from "zod";

import { chefIdField, clientIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { chefHistoryAtClientForAi } from "@/lib/ai/read-model/chef-client-history";

export const chefsHistoryAtClient = defineTool({
  name: "chefs.history_at_client",
  title: "Chef-historie bij een klant",
  description:
    "De staat van dienst van één chef bij één klant: hoe vaak gewerkt, in welke rollen, wanneer voor het laatst, no-shows en annuleringen, en de interne beoordeling (sterren, tags, opmerkingen). Ook de historie uit het oude systeem staat erbij (uren, uitnodigingen, cijfer op een schaal van 1 tot 10): voor overgezette chefs zit het hele trackrecord daar. Voor 'hoe ging het de vorige keren / kan ik chef X weer naar klant Y sturen'. Niet voor het hele oordeel over de koppeling, met duimen en notities (match.intel). Read-only, intern.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    chefId: chefIdField,
    clientId: clientIdField,
  }),
  run: async (input) => {
    const d = await chefHistoryAtClientForAi(input.chefId, input.clientId);
    if (!d) throw new Error("deze chef of klant bestaat niet (meer)");
    // The oude-systeem line comes FIRST when we have no placements of our own: answering
    // "nog niet eerder gewerkt" about a chef with duizenden uren daar is the exact
    // confidently-wrong failure this data was migrated to prevent.
    const oud = d.oudeSysteem;
    const oudTxt = oud
      ? `In het oude systeem: ±${oud.urenGewerkt} uur over ${oud.uitnodigingen} uitnodigingen, beoordeling ${oud.beoordeling}.${oud.let_op ? ` ${oud.let_op}` : ""}`
      : "";
    const summary =
      d.keerGewerkt === 0
        ? oud
          ? `${d.chef} werkte in DIT systeem nog niet bij ${d.klant}, maar wél daarvoor. ${oudTxt}`
          : `${d.chef} heeft nog niet eerder bij ${d.klant} gewerkt.`
        : `${d.chef} werkte ${d.keerGewerkt}× bij ${d.klant}${d.laatst ? ` (laatst ${d.laatst})` : ""}, ${d.gemiddeldeBeoordeling}${d.noShows > 0 ? ` — ⚠ ${d.noShows} no-show(s)` : ""}.${oud ? ` ${oudTxt}` : ""}`;
    return { data: d, summary };
  },
});
