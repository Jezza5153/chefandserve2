/** Putting back what the assistant changed on a chef. */
import { stepsPerField, stillStands, type FieldStep } from "@/lib/ai/runtime/undo/fields";
import { undoKind, type AnyUndoKind } from "@/lib/ai/runtime/undo/kind";
import { changeChef, CHEF_FIELDS, chefValue, findChefRow, type ChefField, type ChefSet } from "@/lib/domain/chef-edit";
import type { Changed } from "@/lib/domain/edit-record";

const NAME: Partial<Record<ChefField, string>> = { phone: "het telefoonnummer", fullName: "de naam", city: "de woonplaats" };
const RATES = { fields: ["hourlyRateMinCents", "hourlyRateMaxCents"], words: "het uurtarief" };

export const chefSteps = (change: Changed<typeof CHEF_FIELDS>) =>
  stepsPerField("chef_fields", "chefId", change, (field) => NAME[field] ?? `het veld "${CHEF_FIELDS[field].label}"`, [RATES]);

export const chefsUndo: Record<string, AnyUndoKind> = {
  chef_fields: undoKind<FieldStep<"chefId", ChefSet>>({
    right: { resource: "chefs", action: "write" },
    still: async ({ chefId, now }) => {
      const chef = await findChefRow(chefId);
      return chef !== undefined && stillStands(now, (field) => chefValue(chef, field as ChefField));
    },
    back: async ({ chefId, was, now }, userId) => (await changeChef({ chefId, set: was, onlyIf: now, editorUserId: userId })).ok,
  }),
};
