/** What the office reads after a week was published, confirmed or planned by a program. */
import type { Finding } from "@/lib/domain/placement-guard";
import type { EmptyPlace, PassedOver } from "@/lib/domain/roster-autofill";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { formatChefRole } from "@/lib/labels";

/** " 3 overgeslagen (Naam, Naam: reden; Naam: reden)." Each reason once. Empty without rows. */
export function namedRows(rows: { chefName: string; label: string }[], what: string): string {
  if (rows.length === 0) return "";
  const names = new Map<string, Set<string>>();
  for (const { chefName, label } of rows) names.set(label, (names.get(label) ?? new Set<string>()).add(chefName));
  return ` ${rows.length} ${what} (${[...names].map(([label, who]) => `${[...who].join(", ")}: ${label}`).join("; ")}).`;
}

/** What publishing does with a concept while another concept of the chef is in its way. Next to the other warnings. */
export function twoConcepts(findings: Finding[]): string[] {
  if (findings.some((f) => f.concept && f.kind === "overlap")) {
    return ["van twee concepten op dezelfde tijd gaat bij publiceren alleen de eerste weg, de tweede wordt overgeslagen"];
  }
  return findings.some((f) => f.onceOffered)
    ? ["van concepten die samen te weinig rust of te veel uren geven gaat bij publiceren de eerste weg, de latere wordt overgeslagen"]
    : [];
}

type Why = keyof PassedOver;

/** Why a program did not pick a chef, in words for the office. Working time is one reason. */
function whyPassedOver(kind: Why): string {
  switch (kind) {
    case "away":
      return "niet beschikbaar";
    case "overlap":
    case "full":
      return "al op een andere dienst";
    case "client_blocked":
      return "geblokkeerd door de klant";
    case "office_rule":
      return "niet meer bij die klant (afspraak van kantoor)";
    case "papers":
      return "papieren of status niet in orde";
    case "level":
      return "ander niveau";
    default:
      return "te weinig rust of te veel uren";
  }
}

/** " 3 chefs overgeslagen: 2 te weinig rust of te veel uren, 1 niet beschikbaar." Empty when nobody was. */
export function passedOverText(passedOver: PassedOver): string {
  const counts = new Map<string, number>();
  for (const [kind, n] of Object.entries(passedOver)) {
    const why = whyPassedOver(kind as Why);
    counts.set(why, (counts.get(why) ?? 0) + n);
  }
  const all = [...counts.values()].reduce((sum, n) => sum + n, 0);
  if (all === 0) return "";
  const reasons = [...counts].sort((a, b) => b[1] - a[1]);
  const why = reasons.length === 1 ? reasons[0]![0] : reasons.map(([text, n]) => `${n} ${text}`).join(", ");
  return ` ${all} ${all === 1 ? "chef" : "chefs"} overgeslagen: ${why}.`;
}

/** "vrijdag 8 januari om 18:00 bij Hotel A". */
export const placeInWords = ({ client, startsAt }: { client: string; startsAt: Date }): string =>
  `${formatDutchDay(startsAt, { weekday: "long", day: "numeric", month: "long" })} om ${formatDutchTime(startsAt)} bij ${client}`;

/** " Leeg: vrijdag 8 januari om 18:00 bij Hotel A, 2 x Sous-chef. Dichtstbij: Sofie (te weinig rust)." Empty without any. */
export function emptyPlacesText(empty: EmptyPlace[], most = 3): string {
  const lines = empty.slice(0, most).map((place) => {
    const closest = place.closest.map(({ chefName, why }) => `${chefName} (${why})`).join(" en ");
    return ` Leeg: ${placeInWords(place)}, ${place.open} x ${formatChefRole(place.role)}.${closest && ` Dichtstbij: ${closest}.`}`;
  });
  const rest = empty.length - lines.length;
  return lines.join("") + (rest > 0 ? ` En nog ${rest} ${rest === 1 ? "dienst" : "diensten"} met een lege plek.` : "");
}
