import type { MatchResult } from "@/lib/domain/matching";
import { officeVerdict, type Verdict } from "@/lib/domain/placement-guard";

/** `remarks`: what matching says besides the check, such as "Niet eerder in segment fine-dining". */
export type MatchVerdict = Verdict & { remarks: string[] };

/** These say about the level what a finding says already, in other words. */
const ABOUT_LEVEL = /^(Eén niveau lager dan gevraagd|Ander niveau dan gevraagd|Vakniveau is nog niet ingevuld)/;
/** Matching and `staffing-intelligence` say this next to the finding about the block list. */
const ON_BLOCK_LIST = "door klant geblokkeerd";

/**
 * A chef in a list of matches: what stands in the way and what to know, in the words of the check,
 * each thing once. `more` holds warnings the screen knows itself.
 */
export function matchVerdict(m: Pick<MatchResult, "findings" | "warnings">, more: string[] = []): MatchVerdict {
  const { blockers, warnings, final } = officeVerdict(m.findings, null);
  const said = [...new Set([...m.warnings, ...more])];
  const labels = m.findings.map((f) => f.label);
  const level = m.findings.some((f) => f.kind === "level");
  return {
    blockers,
    warnings,
    final,
    remarks: said.filter((w) => w !== ON_BLOCK_LIST && !labels.includes(w) && !(level && ABOUT_LEVEL.test(w))),
  };
}
