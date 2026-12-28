/** The role in a request of a client. It holds the word of the form it came from, and forms differ. */
import { vakniveauEnum } from "@/lib/db/schema";
import { formatChefRole } from "@/lib/labels";

export type ChefRole = (typeof vakniveauEnum.enumValues)[number];

/** Words of the forms on the website that are not a role of a chef. */
const OTHER_WORDS: Record<string, string> = {
  chef: "Chef / kok",
  recruitment: "Werving & selectie",
  anders: "Weet ik nog niet",
};

/** How people read the role of a request. */
export function requestRoleLabel(value: string | null | undefined): string {
  const word = value?.trim() ?? "";
  // Anybody can send a form with any word in it, also "constructor".
  return Object.hasOwn(OTHER_WORDS, word) ? OTHER_WORDS[word]! : formatChefRole(word);
}

/** Forms in which one word stands for one role. In the contact form "bediening" is three of them. */
const EXACT_SOURCES = ["native_request", "client_portal"];

/** The role for a shift made from this request, or null: then the office picks one. Never a guess. */
export function roleForShift(source: string | null | undefined, value: string | null | undefined): ChefRole | null {
  if (!EXACT_SOURCES.includes(source ?? "")) return null;
  return vakniveauEnum.enumValues.find((role) => role === value) ?? null;
}
