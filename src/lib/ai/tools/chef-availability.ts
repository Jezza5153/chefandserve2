/**
 * chefs.availability — what is known about the days of one chef in the coming period (owner view).
 * Read-only, owner-gated (chefs.read).
 */
import { z } from "zod";

import { chefIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { chefAvailabilityForAi } from "@/lib/ai/read-model/chef-availability";

export const chefsAvailability = defineTool({
  name: "chefs.availability",
  title: "Beschikbaarheid van een chef",
  description:
    "Wat er over de beschikbaarheid van één chef bekend is: welke dagen geblokkeerd zijn (door de chef zelf, door kantoor of als goedgekeurd vrij, met de reden als die er is) en welke dagen als vrij zijn gemarkeerd. Geen blokkade betekent 'niet bekend', niet 'zeker vrij'. Voor 'wanneer is chef X beschikbaar / is hij zaterdag vrij'. Niet om een dag te wijzigen (chefs.set_availability) en niet voor de vraag wie er op een dag kan (chefs.match_requirement, of shifts.suggest_chefs als de dienst er al is). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    chefId: chefIdField,
    days: z.number().int().min(1).max(90).optional().describe("Hoeveel dagen vooruit. Standaard 30"),
  }),
  run: async (input) => {
    const d = await chefAvailabilityForAi({ chefId: input.chefId, days: input.days ?? 30 });
    if (!d) throw new Error("deze chef bestaat niet (meer)");
    return {
      data: d,
      summary:
        d.doorgegeven === 0
          ? `${d.chef} heeft nog geen beschikbaarheid doorgegeven voor de komende ${d.dagen} dagen.`
          : `${d.chef}: ${d.geblokkeerd.length} geblokkeerde dag(en), ${d.expliciet_vrij.length} expliciet vrij (komende ${d.dagen} dagen).`,
    };
  },
});
