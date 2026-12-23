/** What the office reads after a week was published, confirmed or planned by a program. */
import type { Finding } from "@/lib/domain/placement-guard";
import type { PassedOver } from "@/lib/domain/roster-autofill";

/** " 3 overgeslagen (Naam, Naam: reden; Naam: reden)." Each reason once. Empty without rows. */
export function namedRows(rows: { chefName: string; label: string }[], what: string): string {
  if (rows.length === 0) return "";
  const names = new Map<string, Set<string>>();
  for (const { chefName, label } of rows) names.set(label, (names.get(label) ?? new Set<string>()).add(chefName));
  return ` ${rows.length} ${what} (${[...names].map(([label, who]) => `${[...who].join(", ")}: ${label}`).join("; ")}).`;
}

/** What publishing does with a concept while the chef has another one at that time. Next to the other warnings. */
export function twoConcepts(findings: Finding[]): string[] {
  return findings.some((f) => f.concept && f.kind === "overlap")
    ? ["van twee concepten op dezelfde tijd gaat bij publiceren alleen de eerste weg, de tweede wordt overgeslagen"]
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
