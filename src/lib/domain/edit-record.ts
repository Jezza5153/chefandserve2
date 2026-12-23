/**
 * What changing a chef (`chef-edit.ts`) and changing a client (`client-edit.ts`) share: a table of
 * fields that says how each is read from a form, and a save that only goes over what was just read.
 */
import { sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import { changedFields, typedFields } from "@/lib/typed-fields";

export type Typed = ReturnType<typeof typedFields>;
/** Every field the office can change: its name on the screen, and how a form with that field is read. */
export type Fields = Record<string, { label: string; read: (typed: Typed, form: FormData, field: string) => unknown }>;
export type SetOf<F extends Fields> = { [K in keyof F]?: ReturnType<F[K]["read"]> };

/** An empty list is no list. */
export const some = <T>(values: T[]): T[] | null => (values.length > 0 ? values : null);
export const optional = (label: string) => ({ label, read: (typed: Typed, _: FormData, field: string) => typed.text(field) || null });

/** Reads these fields from a form. One mistake and there is a `problem`: then save nothing. */
export function readFields<F extends Fields>(table: F, form: FormData, fields: readonly (keyof F & string)[]): { set: SetOf<F>; problem: string | null } {
  const typed = typedFields(form);
  const set = Object.fromEntries(fields.map((field) => [field, table[field]!.read(typed, form, field)])) as SetOf<F>;
  return { set, problem: typed.problem() };
}

export const CHANGED_MEANWHILE = "Iemand anders heeft deze gegevens net gewijzigd. Kijk eerst hoe ze nu staan.";

/** `was` and `now`: only the fields that changed. `name`: of the chef or client, as it is now. */
export type Changed<F extends Fields> = { ok: true; id: string; name: string; changed: (keyof F & string)[]; was: SetOf<F>; now: SetOf<F> };
export type ChangeResult<F extends Fields> = Changed<F> | { ok: false; error: string };

/**
 * What saving `set` comes down to, or null when a field of `onlyIf` holds something else by now.
 * A field that is undefined was not asked for.
 */
export function whatChanges<F extends Fields>(set: SetOf<F>, onlyIf: SetOf<F>, valueOf: (field: keyof F & string) => unknown): Pick<Changed<F>, "changed" | "was" | "now"> | null {
  const standing = (of: object): Record<string, unknown> => Object.fromEntries(Object.keys(of).map((field) => [field, valueOf(field)]));
  if (Object.keys(changedFields<object>(onlyIf, standing(onlyIf))).length > 0) return null;
  const asked: Record<string, unknown> = Object.fromEntries(Object.entries(set).filter(([, value]) => value !== undefined));
  const now = changedFields(asked, standing(asked));
  return { changed: Object.keys(now), was: standing(now) as SetOf<F>, now: now as SetOf<F> };
}

/** The judgement of the office with these sentences changed. An empty one goes, and without any there is nothing. */
export function judgementWith<T extends object>(standing: T | null, changes: { [K in keyof T]?: string | null }): T | null {
  const kept = Object.entries({ ...standing, ...changes }).filter(([, text]) => text);
  return kept.length > 0 ? (Object.fromEntries(kept) as T) : null;
}

/** These columns still hold what `row` says: a colleague can have saved one of them since it was read. */
export const stillAs = <R extends object>(table: { [K in keyof R]: PgColumn }, row: R, columns: Iterable<keyof R>): SQL[] =>
  [...columns].map((column) => sql`${table[column]} is not distinct from ${sql.param(row[column], table[column])}`);
