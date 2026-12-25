/**
 * How the assistant names the fields it wants to change: `[{ field, value, how }]`. They are put in a form
 * and read by the same function as the form of the page, so what is refused there is refused here.
 */
import { z } from "zod";

import type { Fields } from "@/lib/domain/edit-record";

export const refuse = (why: string): never => {
  throw new Error(why);
};

export type Choice = { key: string; label: string };
export const named = (keys: readonly string[], label: (key: string) => string): Choice[] => keys.map((key) => ({ key, label: label(key) }));

/** The input of a tool that changes fields. `lists` in words: which fields take `how`. */
export const setInput = <F extends string>(fields: [F, ...F[]], lists: string) =>
  z
    .array(
      z.object({
        field: z.enum(fields).describe("Welk veld"),
        value: z.string().max(1000).describe("De nieuwe waarde zoals op het scherm. Leeg = leegmaken"),
        how: z.enum(["replace", "add", "remove"]).optional().describe(`Alleen bij ${lists}: erbij of eraf. Standaard de hele lijst`),
      }),
    )
    .min(1)
    .max(12)
    .describe("Alleen de velden die veranderen");
type Asked<F extends string> = { field: F; value: string; how?: "replace" | "add" | "remove" }[];

const plain = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, "");
const parts = (value: string) => value.split(",").map((part) => part.trim()).filter(Boolean);

type Table<F extends string> = {
  fields: Pick<Fields, F>;
  /** What stands there now. */
  valueOf: (field: F) => unknown;
  lists: readonly F[];
  /** What can be chosen, by the word on the screen or by its code. Every other field is free text. */
  choices: Partial<Record<F, readonly Choice[]>>;
  /** Fields the form of the page calls something else. */
  formName?: Partial<Record<F, string>>;
};

/** The form with these fields, or an error in the words of the screen. */
export function formOf<F extends string>(asked: Asked<F>, { fields, valueOf, lists, choices, formName }: Table<F>): FormData {
  if (new Set(asked.map(({ field }) => field)).size < asked.length) refuse("Noem elk veld één keer.");
  const choose = (field: F, typed: string): string => {
    const known = choices[field] ?? [];
    const found = known.find(({ key, label }) => plain(key) === plain(typed) || plain(label) === plain(typed));
    return found?.key ?? refuse(`${fields[field].label}: "${typed}" staat niet in de lijst. Kies uit: ${known.map(({ label }) => label).join(", ")}.`);
  };
  const form = new FormData();
  for (const { field, value, how = "replace" } of asked) {
    const name = formName?.[field] ?? field;
    if (!lists.includes(field)) {
      if (how !== "replace") refuse(`${fields[field].label}: dit veld is geen lijst. Geef de hele nieuwe waarde.`);
      form.set(name, choices[field] && value.trim() ? choose(field, value.trim()) : value);
      continue;
    }
    const typed = choices[field] ? parts(value).map((part) => choose(field, part)) : parts(value);
    const has = (valueOf(field) as string[] | null) ?? [];
    const isIn = (list: string[], word: string) => list.some((other) => other.toLowerCase() === word.toLowerCase());
    const list = how === "add" ? [...has, ...typed.filter((word) => !isIn(has, word))] : how === "remove" ? has.filter((word) => !isIn(typed, word)) : typed;
    if (choices[field]) for (const key of list) form.append(name, key);
    else form.set(name, list.join(", "));
  }
  return form;
}

/** What stands in a field, in words. `word`: how one value reads on the screen. */
export function inWords(value: unknown, word: (one: string) => string = String): string {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return "leeg";
  if (typeof value === "boolean") return value ? "Ja" : "Nee";
  return Array.isArray(value) ? value.map(word).join(", ") : word(String(value));
}
export const wordOf = (choices: readonly Choice[] | undefined) => (key: string) => choices?.find((choice) => choice.key === key)?.label ?? key;
