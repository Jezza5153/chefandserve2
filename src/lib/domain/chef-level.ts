/** The levels a chef can have, and who may work at which. */

/** Higher index = more senior. */
export const VAKNIVEAU_LADDER = [
  "keukenhulp",
  "commis",
  "chef_de_partie",
  "sous_chef",
  "chef_de_cuisine",
  "executive_chef",
] as const;

export const BEDIENING_LADDER = ["runner", "host", "bediening"] as const;

/**
 * Is the chef at the level the shift asks for, or above it on the same ladder?
 * Specialists count for their own role only. No level known is a no.
 */
export function meetsLevel(chefLevel: string | null, shiftLevel: string): boolean {
  if (!chefLevel) return false;
  if (chefLevel === shiftLevel) return true;
  for (const ladder of [VAKNIVEAU_LADDER, BEDIENING_LADDER] as (readonly string[])[]) {
    const asked = ladder.indexOf(shiftLevel);
    if (asked !== -1) return ladder.indexOf(chefLevel) > asked;
  }
  return false;
}
