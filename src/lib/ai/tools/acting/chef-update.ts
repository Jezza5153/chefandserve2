/** chefs.update: one or more fields of a chef, read and refused in the same words as on the chef page. */
import { z } from "zod";

import { chefSteps } from "@/lib/ai/runtime/undo/chefs";
import { formOf, inWords, named, refuse, setInput, wordOf, type Choice } from "@/lib/ai/tools/acting/typed-set";
import { chefIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { chefStatusEnum, segmentEnum, vakniveauEnum } from "@/lib/db/schema";
import { changeChef, CHEF_FIELDS, type ChefField, chefValue, findChefRow, readChefForm } from "@/lib/domain/chef-edit";
import { whoSharesEmail } from "@/lib/domain/shared-email";
import { SKILL_TAGS } from "@/lib/domain/skill-tags";
import { formatEuro } from "@/lib/hours-labels";
import { formatChefRole, formatChefStatus, formatSegment } from "@/lib/labels";

/** The notes are not in here: what the assistant should keep goes in its memory, with who said it. */
const OPEN = Object.keys(CHEF_FIELDS).filter((field) => field !== "notes") as [ChefField, ...ChefField[]];
const RATES: readonly ChefField[] = ["hourlyRateMinCents", "hourlyRateMaxCents"];
/** Somebody else gets the mail from now on, or the chef is no longer asked for work. */
const WEIGHTY: readonly ChefField[] = ["email", "status"];
const CHOICES: Partial<Record<ChefField, readonly Choice[]>> = {
  status: named(chefStatusEnum.enumValues, formatChefStatus),
  vakniveau: named(vakniveauEnum.enumValues, formatChefRole),
  segments: named(segmentEnum.enumValues, formatSegment),
  skillTags: SKILL_TAGS,
  whatsappEnabled: [{ key: "true", label: "Ja" }, { key: "false", label: "Nee" }],
};

const chefUpdate = z.object({ chefId: chefIdField, set: setInput(OPEN, "segments, skillTags, languages en ownerTags") });
export type ChefUpdate = z.infer<typeof chefUpdate>;

/** What stands in a field, in words. */
export const chefValueInWords = (field: ChefField, value: unknown): string =>
  inWords(value, RATES.includes(field) ? (cents) => formatEuro(Number(cents)) : field === "travelRadiusKm" ? (km) => `${km} km` : wordOf(CHOICES[field]));

/**
 * What the input asks, read like the form of the page, or an error that says what is wrong. The card
 * and the tool read it with this same function.
 */
export async function readChefUpdate({ chefId, set: asked }: ChefUpdate) {
  const chef = (await findChefRow(chefId)) ?? refuse("Deze chef bestaat niet (meer).");
  const form = formOf<ChefField>(asked, {
    fields: CHEF_FIELDS,
    valueOf: (field) => chefValue(chef, field),
    lists: ["segments", "skillTags", "languages", "ownerTags"],
    choices: CHOICES,
    formName: { hourlyRateMinCents: "hourlyRateMinEur", hourlyRateMaxCents: "hourlyRateMaxEur" },
  });
  const { set, problem } = readChefForm(form, asked.map(({ field }) => field));
  if (problem) refuse(problem);
  if (set.email && set.email !== chef.email?.toLowerCase()) {
    const names = await whoSharesEmail("chef", chefId, set.email);
    if (names) refuse(`${set.email} staat ook bij ${names}. Is dat zo bedoeld, zet het er dan zelf op, op de chefpagina.`);
  }
  return { chef, set };
}

export const chefsUpdate = defineTool({
  name: "chefs.update",
  title: "Gegevens van een chef wijzigen",
  description:
    "Wijzigt wat kantoor op de chefpagina invult: contact, adres, niveau, segmenten, vaardigheden, talen, ervaring, reisafstand, eigen labels, het oordeel van kantoor, WhatsApp, status en uurtarief. Voor 'zet het nummer van Kees op ...' of 'Kees doet ook patisserie'. Tarief, e-mail en status vragen eerst een ja. Niet voor BSN, IBAN, ID, geboortedatum of contractvorm (alleen op de chefpagina), een wijziging die de chef zelf aanvroeg (chefs.decide_request) of een losse notitie (memory.remember).",
  risk: "self",
  raise: ({ set }) => {
    const has = (fields: readonly ChefField[]) => set.some(({ field }) => fields.includes(field));
    return has(RATES) ? "financial" : has(WEIGHTY) ? "outbound" : null;
  },
  permission: { resource: "chefs", action: "write" },
  input: chefUpdate,
  describeAction: ({ set }) => `Gegevens van een chef wijzigen: ${set.map(({ field }) => CHEF_FIELDS[field].label).join(", ")}.`,
  run: async (input, { actor }) => {
    const { chef, set } = await readChefUpdate(input);
    const res = await changeChef({ chefId: chef.id, set, editorUserId: actor.requestedByUserId });
    if (!res.ok) return refuse(res.error);
    const changed = res.changed.map((field) => CHEF_FIELDS[field].label.toLowerCase());
    return {
      // Not the old values: only the button "Ongedaan maken" needs those.
      data: { chefId: chef.id, changed },
      undo: chefSteps(res),
      summary: changed.length > 0 ? `${res.name} bijgewerkt (${changed.join(", ")}).` : "Er is niets gewijzigd: het stond al zo.",
    };
  },
});
