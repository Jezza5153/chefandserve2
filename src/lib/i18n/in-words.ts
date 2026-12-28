/** Words that come from the data, in the language of the chef. Safe in a client component. */
import type { Dict } from "@/lib/i18n/get-dict";
import type { Locale } from "@/lib/i18n/locales";
import { formatShiftRole } from "@/lib/labels";

/** The work of a shift. */
export const roleIn = (t: Dict, role: string): string =>
  Object.hasOwn(t.roles, role) ? t.roles[role as keyof Dict["roles"]] : formatShiftRole(role);

/** "7 uur 30 min", as `formatWorkedMinutes` says it. */
export function workedIn(t: Dict, minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} ${t.common.hourUnit}` : "", rest || !hours ? `${rest} min` : ""].filter(Boolean).join(" ");
}

/** What the code behind a chef page says in Dutch only: `getChefWarmStatus`, `missingItems`, the reasons of the matching and the skills. */
const IN_ENGLISH: [RegExp, string][] = [
  [/^Je profiel is sterk$/, "Your profile is strong"],
  [/^Goed bezig$/, "Keep it up"],
  [/^Reageert snel$/, "Quick to reply"],
  [/^Vaak inzetbaar$/, "Often available"],
  [/^Altijd komen opdagen$/, "Always showed up"],
  [/^1 dienst gedraaid$/, "1 shift worked"],
  [/^(\d+) diensten gedraaid$/, "$1 shifts worked"],
  [/^Vakniveau$/, "Level"],
  [/^Plaats$/, "City"],
  [/^Uurtarief$/, "Hourly rate"],
  [/^Telefoon$/, "Phone"],
  [/^Segmenten$/, "Segments"],
  [/^Specialiteiten$/, "Specialities"],
  [/^Talen$/, "Languages"],
  [/^Vervoer$/, "Transport"],
  [/^Voorkeuren$/, "Preferences"],
  [/^Postcode$/, "Postal code"],
  [/^Binnen reisafstand$/, "Within travelling distance"],
  [/^Reageert betrouwbaar op voorstellen$/, "Replies reliably to offers"],
  [/^Precies het gevraagde niveau: (.*)$/, "Exactly the level asked for: $1"],
  [/^Eén niveau hoger dan gevraagd: (.*) \(gevraagd: (.*)\)$/, "One level above what is asked: $1 (asked: $2)"],
  [/^Segment-ervaring: (.*)$/, "Experience in this segment: $1"],
  [/^(\d+) jaar ervaring$/, "$1 years of experience"],
  [/^Zelfde stad \((.*)\)$/, "Same city ($1)"],
  [/^Spreekt (.*)$/, "Speaks $1"],
  [/^Voorkeur sluit aan: (.*)$/, "Fits your preference: $1"],
  // The list of skills, src/lib/domain/skill-tags.ts.
  [/^Keuken & technieken$/, "Kitchen and techniques"],
  [/^Soort gelegenheid$/, "Kind of place"],
  [/^Diëten & veiligheid$/, "Diets and safety"],
  [/^Service & rollen$/, "Service and roles"],
  [/^Grill \/ bakkerij$/, "Grill / bakery"],
  [/^Koude keuken \/ garde manger$/, "Cold kitchen / garde manger"],
  [/^Sauzen \/ saucier$/, "Sauces / saucier"],
  [/^Wereldkeuken$/, "World cuisine"],
  [/^Ontbijt$/, "Breakfast"],
  [/^Zorg \/ instelling$/, "Care / institution"],
  [/^Hoog volume$/, "High volume"],
  [/^Allergenen \/ HACCP$/, "Allergens / HACCP"],
  [/^Vegan \/ vegetarisch$/, "Vegan / vegetarian"],
  [/^Medische diëten$/, "Medical diets"],
  [/^Leidinggevend \/ sous$/, "Leading a team / sous"],
  [/^Gastcontact \/ pass$/, "Guest contact / pass"],
  [/^Wijn-pairing$/, "Wine pairing"],
];

/** Such a line in the language of the chef. One that is not known here stays as it is. */
export function lineIn(locale: Locale, line: string): string {
  const known = locale === "en" ? IN_ENGLISH.find(([dutch]) => dutch.test(line)) : undefined;
  return known ? line.replace(...known) : line;
}
