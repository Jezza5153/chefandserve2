/** What the office agreed and what somebody wants remembered, in the words of the assistant and its cards. */
import { redact } from "@/lib/ai/rag/redact";
import type { ToolContext } from "@/lib/ai/types";
import { listFacts, RULE_TEXT, type By, type FactEffect, type FactRow } from "@/lib/domain/facts";
import { formatDutchDay } from "@/lib/dutch-time";

const RULE: Record<FactEffect, string> = { block: "niet meer bij", penalty: "liever niet bij", boost: "graag bij" };

/** "Chef Een niet meer bij Hotel Noord" */
export const ruleInWords = (effect: FactEffect, chef: string, client: string) => `${chef} ${RULE[effect]} ${client}`;

export const factDay = (day: Date | string) => formatDutchDay(day, { day: "numeric", month: "long", year: "numeric" });

export function howLong({ validUntil, reviewAt }: { validUntil: string | null; reviewAt?: Date | null }): string {
  if (validUntil) return factDay(validUntil);
  return reviewAt ? `geen einddatum, controle in ${formatDutchDay(reviewAt, { month: "long", year: "numeric" })}` : "geen einddatum";
}

/** Whoever asks something in the chat, as the one who says it. */
export const fromChat = ({ actor }: Pick<ToolContext, "actor">): By => ({
  userId: actor.requestedByUserId,
  rights: actor.effectivePerms,
  source: "chat",
});

/** The way to name it when it is put back: who it is about, never what it says. */
export function factName({ kind, chef, client }: Pick<FactRow, "kind"> & { chef: string | null; client: string | null }): string {
  if (kind === "rule") return `de vaste regel voor ${chef} bij ${client}`;
  return kind === "fact" ? `wat kantoor onthield over ${[chef, client].filter(Boolean).join(" bij ")}` : "wat ik voor jou onthield";
}

/** One line, as the model reads it. */
export function factInWords({ kind, effect, statement, chef, client, saidBy, decidedAt, validUntil }: FactRow): string {
  const about = kind === "rule" ? ruleInWords(effect!, chef!.name, client!.name) : [chef?.name, client?.name].filter(Boolean).join(" bij ");
  // A rule without a reason of its own has the words of the rule as its sentence.
  const said = effect && statement === RULE_TEXT[effect] ? "" : redact(statement).text;
  const who = [saidBy, decidedAt && factDay(decidedAt), validUntil && `tot en met ${factDay(validUntil)}`].filter(Boolean).join(", ");
  return `${kind === "rule" ? "Vaste regel: " : ""}${[about, said].filter(Boolean).join(": ")}${who && ` (${who})`}`;
}

/** With a file goes what the office agreed about the same chef or client. */
const MOST_WITH_A_FILE = 6;
export async function agreedAbout(about: { chefId: string } | { clientId: string }, reader: By): Promise<{ lines: string[]; total: number }> {
  const facts = await listFacts(about, reader);
  // The planning obeys a rule, so those first.
  const ordered = [...facts.filter((f) => f.kind === "rule"), ...facts.filter((f) => f.kind !== "rule")];
  return { lines: ordered.slice(0, MOST_WITH_A_FILE).map(factInWords), total: ordered.length };
}
