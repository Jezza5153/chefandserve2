/** Putting back what the assistant changed on a chef. */
import { and, eq, isNull } from "drizzle-orm";

import { undoKind, type AnyUndoKind } from "@/lib/ai/runtime/undo/kind";
import { db } from "@/lib/db/client";
import { chefs, type UndoStep } from "@/lib/db/schema";
import { isChefContactField, updateChefContact, type ChefContactField, type UpdateChefContactResult } from "@/lib/domain/chef-edit";

type ContactStep = { chefId: string; field: ChefContactField; was: string | null; now: string | null };

const FIELD: Record<ChefContactField, string> = { phone: "het telefoonnummer", fullName: "de naam", city: "de woonplaats" };

/** One step for each field, so a field that somebody changed later stays and the others go back. */
export function chefContactSteps({ chefId, name, was, now }: Extract<UpdateChefContactResult, { ok: true }>): UndoStep[] {
  return Object.keys(now)
    .filter(isChefContactField)
    .map((field) => ({
      kind: "chef_contact",
      data: { chefId, field, was: was[field] ?? null, now: now[field] ?? null } satisfies ContactStep,
      label: `${FIELD[field]} van ${name}`,
    }));
}

export const chefsUndo: Record<string, AnyUndoKind> = {
  chef_contact: undoKind<ContactStep>({
    right: { resource: "chefs", action: "write" },
    still: async ({ chefId, field, now }) => {
      const [chef] = await db.select({ value: chefs[field] }).from(chefs).where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt)));
      return chef !== undefined && chef.value === now;
    },
    back: async ({ chefId, field, was, now }, userId) =>
      (await updateChefContact({ chefId, editorUserId: userId, [field]: was, onlyIf: { [field]: now } })).ok,
  }),
};
