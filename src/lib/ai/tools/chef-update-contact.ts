/**
 * chefs.update_contact: "het nummer van deze chef klopt niet, zet het op ...". Only what the office may
 * put right without the chef: phone, name and town. It runs at once, and can be undone per field.
 */
import { z } from "zod";

import { chefContactSteps } from "@/lib/ai/runtime/undo/chefs";
import { updateChefContact } from "@/lib/domain/chef-edit";
import { chefIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";

export const chefsUpdateContact = defineTool({
  name: "chefs.update_contact",
  title: "Chef-contact bijwerken",
  description:
    "Verbetert het telefoonnummer, de naam of de woonplaats van een chef, meteen en zonder bevestiging. Geef alleen de velden die veranderen. Voor 'het nummer van chef X klopt niet, zet het op ...'. Niet voor BSN, IBAN, ID, vakniveau of tarief: dat past iemand aan op de chefpagina. Niet voor een wijziging die de chef zelf aanvroeg (chefs.approve_profile_change).",
  risk: "self",
  permission: { resource: "chefs", action: "write" },
  input: z.object({
    chefId: chefIdField,
    phone: z.string().max(40).optional().describe("Nieuw telefoonnummer"),
    fullName: z.string().max(120).optional().describe("Nieuwe voor- en achternaam"),
    city: z.string().max(80).optional().describe("Nieuwe woonplaats"),
  }),
  run: async (input, ctx) => {
    const res = await updateChefContact({
      chefId: input.chefId,
      editorUserId: ctx.actor.requestedByUserId,
      phone: input.phone,
      fullName: input.fullName,
      city: input.city,
    });
    if (!res.ok) return { data: res, summary: `Niet gelukt: ${res.error}` };
    return {
      // Not the old values: only the button "Ongedaan maken" needs those.
      data: { ok: true, chefId: res.chefId, changed: res.changed },
      undo: chefContactSteps(res),
      // With the name: above a later chat this line stands alone next to the button.
      summary: res.changed.length ? `${res.name} bijgewerkt (${res.changed.join(", ")}).` : "Geen wijzigingen — stond al zo.",
    };
  },
});
