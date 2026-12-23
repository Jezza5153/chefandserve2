/** The steps back of a change of a chef or client: one for each field that changed. */
import type { UndoStep } from "@/lib/db/schema";
import type { Changed, Fields } from "@/lib/domain/edit-record";
import { changedFields } from "@/lib/typed-fields";

type Of = "chefId" | "clientId";
export type FieldStep<O extends Of, S> = Record<O, string> & { was: S; now: S };

/**
 * One step for each field, so a field that somebody changed later stays and the others go back. The fields
 * of `together` go back at once or not at all. `words` is the field in the sentence "... van Hotel A is
 * daarna veranderd".
 */
export function stepsPerField<F extends Fields>(
  kind: string,
  of: Of,
  { id, name, changed, was, now }: Changed<F>,
  words: (field: keyof F & string) => string,
  together: { fields: readonly string[]; words: string }[] = [],
): UndoStep[] {
  const taken = together.flatMap((group) => group.fields);
  const groups = [
    ...changed.filter((field) => !taken.includes(field)).map((field) => ({ fields: [field], words: words(field) })),
    ...together.map((group) => ({ ...group, fields: changed.filter((field) => group.fields.includes(field)) })).filter((group) => group.fields.length > 0),
  ];
  const only = (from: object, fields: string[]) => Object.fromEntries(fields.map((field) => [field, (from as Record<string, unknown>)[field] ?? null]));
  return groups.map((group) => ({
    kind,
    data: { [of]: id, was: only(was, group.fields), now: only(now, group.fields) },
    label: `${group.words} van ${name}`,
  }));
}

/** Whether every field of `now` still stands like that. */
export const stillStands = (now: object, valueOf: (field: string) => unknown): boolean =>
  Object.keys(changedFields(now, Object.fromEntries(Object.keys(now).map((field) => [field, valueOf(field)])))).length === 0;
