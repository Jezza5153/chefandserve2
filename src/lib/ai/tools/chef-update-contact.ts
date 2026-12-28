/**
 * chefs.update_contact: "het nummer van deze chef klopt niet, zet het op ...". Only what the office may
 * put right without the chef: phone, name and town. It runs at once, and can be undone per field.
 */
import { z } from "zod";

import { chefSteps } from "@/lib/ai/runtime/undo/chefs";
import { changeChef, CHEF_FIELDS } from "@/lib/domain/chef-edit";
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
    const { chefId, ...typed } = input;
    // Null: nothing filled in. A chef always keeps a name.
    const set = Object.fromEntries(Object.entries(typed).map(([field, value]) => [field, value?.trim() || (field === "fullName" ? undefined : value === undefined ? undefined : null)]));
    const res = await changeChef({ chefId, set, editorUserId: ctx.actor.requestedByUserId, action: "chefs.contact_updated" });
    if (!res.ok) return { data: res, summary: `Niet gelukt: ${res.error}` };
    const changed = res.changed.map((field) => CHEF_FIELDS[field].label.toLowerCase());
    return {
      // Not the old values: only the button "Ongedaan maken" needs those.
      data: { ok: true, chefId, changed },
      undo: chefSteps(res),
      // With the name: above a later chat this line stands alone next to the button.
      summary: changed.length ? `${res.name} bijgewerkt (${changed.join(", ")}).` : "Geen wijzigingen — stond al zo.",
    };
  },
});
