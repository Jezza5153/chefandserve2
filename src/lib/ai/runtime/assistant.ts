/** What a person does with an action of the assistant: change its text, approve it. No model comes near this. */
import { aiConfirmSecret } from "@/lib/ai/config";
import { fingerprintOf, prepareAction, type ActionCard } from "@/lib/ai/runtime/action-card";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { aiAuditSink } from "@/lib/ai/runtime/audit-sink";
import { withDraft, type Draft } from "@/lib/ai/runtime/card-words";
import { hashInput, mintConfirmToken } from "@/lib/ai/runtime/confirm-token";
import { executeTool } from "@/lib/ai/runtime/execute";
import { UNSURE, type Result } from "@/lib/ai/runtime/store";
import { forModel, forPerson } from "@/lib/ai/runtime/tool-result";
import { buildRegistry } from "@/lib/ai/tools/index";
import type { AnyTool, ToolResult } from "@/lib/ai/types";

type Approved = {
  userId: string;
  tool: string;
  input: unknown;
  /** Of the card as the person saw it. */
  fingerprint: string | null;
};

/**
 * The caller has claimed the action, so this runs once, and only when the facts on the card still
 * hold. Gives back how it ended; it does not throw.
 */
export async function runApprovedAction(action: Approved): Promise<Result & { ended: "done" | "failed" }> {
  const tool = buildRegistry().get(action.tool);
  if (!tool) {
    const gone = "Deze actie bestaat niet meer. Er is niets uitgevoerd.";
    return { ended: "failed", content: gone, outcome: gone };
  }
  try {
    const result = await carryOut(tool, action);
    return { ended: result.status === "ok" ? "done" : "failed", content: forModel(tool, result), outcome: forPerson(result) };
  } catch (err) {
    console.error(`[ai] approved ${tool.name} failed:`, err instanceof Error ? err.message : err);
    return { ended: "failed", content: UNSURE, outcome: `${tool.title}: ${UNSURE}` };
  }
}

/** Signing and checking happen here with the stored input: a browser never holds the signature. */
async function carryOut(tool: AnyTool, { userId, input, fingerprint }: Approved): Promise<ToolResult> {
  const actor = await resolveAiActor(userId);
  const now = await prepareAction(tool, input, userId);
  if (!now.ok || fingerprintOf(now.card) !== fingerprint) {
    const reason = now.ok ? "De gegevens zijn intussen veranderd. Vraag de assistent om het opnieuw klaar te zetten." : now.error;
    return { status: "error", error: `Er is niets uitgevoerd. ${reason}` };
  }
  const confirmSecret = aiConfirmSecret();
  const parsed = tool.input.safeParse(input);
  const confirmation = mintConfirmToken({
    tool: tool.name,
    inputHash: hashInput(parsed.success ? parsed.data : input),
    actorUserId: actor.requestedByUserId,
    secret: confirmSecret,
  });
  return executeTool(tool, input, { actor, channel: "dashboard", confirmation }, { auditSink: aiAuditSink, confirmSecret });
}

/**
 * The person changed the text on a card. The new card is made like the first one: with the rights of
 * this person and from what the database says now. `more`: something else on it is different too, like
 * who gets it. Nothing is stored here.
 */
export async function redraft(
  userId: string,
  old: { tool: string; input: unknown; card: ActionCard },
  draft: Draft,
): Promise<{ ok: true; input: unknown; card: ActionCard; fingerprint: string; more: boolean } | { ok: false; error: string }> {
  const tool = buildRegistry().get(old.tool);
  const input = withDraft(old.input, old.card, draft);
  if (!tool || !input) return { ok: false, error: "Deze tekst kun je hier niet aanpassen." };
  if (!tool.input.safeParse(input).success) return { ok: false, error: "Deze tekst past niet: te kort of te lang." };
  const actor = await resolveAiActor(userId);
  const gate = { auditSink: aiAuditSink, confirmSecret: aiConfirmSecret(), askFirst: true };
  const allowed = await executeTool(tool, input, { actor, channel: "dashboard" }, gate);
  if (allowed.status !== "needs_confirmation") return { ok: false, error: forPerson(allowed) };
  const now = await prepareAction(tool, input, userId);
  if (!now.ok) return now;
  const more = besidesText(now.card) !== besidesText(old.card);
  return { ok: true, input: now.input, card: now.card, fingerprint: fingerprintOf(now.card), more };
}

const besidesText = ({ title, risk, lines, recipients, warning }: ActionCard) =>
  fingerprintOf({ title, risk, recipients, warning, lines: lines.filter(({ label }) => label !== "Onderwerp") });
