/**
 * What a person does with an action of the assistant: change its text, take lines out, approve it. No
 * model comes near this.
 */
import { aiConfirmSecret } from "@/lib/ai/config";
import { fingerprintOf, prepareAction, type ActionCard, type CardItem, type PreparedAction } from "@/lib/ai/runtime/action-card";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { aiAuditSink } from "@/lib/ai/runtime/audit-sink";
import { whenTicked, withDraft, type Draft } from "@/lib/ai/runtime/card-words";
import { hashInput, mintConfirmToken } from "@/lib/ai/runtime/confirm-token";
import { executeTool } from "@/lib/ai/runtime/execute";
import { linesInWords } from "@/lib/ai/runtime/lines";
import { UNSURE, type Result } from "@/lib/ai/runtime/store";
import { forModel, forPerson } from "@/lib/ai/runtime/tool-result";
import { buildRegistry } from "@/lib/ai/tools/index";
import type { AnyTool, LineEnd, ToolResult } from "@/lib/ai/types";
import type { UndoStep } from "@/lib/db/schema";

type Approved = {
  /** Of the action, for the log. */
  id: string;
  userId: string;
  tool: string;
  input: unknown;
  /** The card as the person saw it, and its fingerprint. */
  card: ActionCard;
  fingerprint: string | null;
  /** The lines that the person took out, by their place on the card. */
  leaveOut: number[];
};
type Ended = Result & {
  ended: "done" | "failed";
  undo?: UndoStep[];
  /** Who it was about, by id. Not for the model. */
  about?: string[];
};

/**
 * The caller has claimed the action, so this runs once, and only when the facts on the card still
 * hold. Gives back how it ended; it does not throw.
 */
export async function runApprovedAction(action: Approved): Promise<Ended> {
  const tool = buildRegistry().get(action.tool);
  if (!tool) {
    const gone = "Deze actie bestaat niet meer. Er is niets uitgevoerd.";
    return { ended: "failed", content: gone, outcome: gone };
  }
  try {
    const { result, plan } = await carryOut(tool, action);
    const content = forModel(tool, result);
    if (result.status !== "ok") return { ended: "failed", content, outcome: forPerson(result) };
    const { undo, about } = result;
    return { ended: "done", content, outcome: result.summary, undo, about, ...(plan && listOutcome(action.card, plan, content, result.lines)) };
  } catch (err) {
    console.error(`[ai] approved ${tool.name} failed:`, err instanceof Error ? err.message : err);
    return { ended: "failed", content: UNSURE, outcome: `${tool.title}: ${UNSURE}` };
  }
}

const CHANGED = "De gegevens zijn intussen veranderd. Vraag de assistent om het opnieuw klaar te zetten.";
const nothing = (reason: string): ToolResult => ({ status: "error", error: `Er is niets uitgevoerd. ${reason}` });

/** Signing and checking happen here with the stored input: a browser never holds the signature. */
async function carryOut(tool: AnyTool, action: Approved): Promise<{ result: ToolResult; plan?: Plan }> {
  const { userId, card, fingerprint, leaveOut } = action;
  const actor = await resolveAiActor(userId);
  const now = await prepareAction(tool, action.input, userId);
  if (!now.ok) return { result: nothing(now.error) };
  const same = fingerprintOf(now.card) === fingerprint;
  // With money or a message in it the person has to see the whole card again. Else only a changed line drops out.
  if (!same && !(card.items && now.listIn && sameButForLines(card, now.card))) return { result: nothing(CHANGED) };

  let input = action.input;
  let plan: Plan | undefined;
  if (card.items) {
    const field = now.listIn!;
    plan = planOf(card.items, valuesIn(action.input, field), now, leaveOut);
    if (plan.values.length === 0) return { result: nothing(linesInWords(labelsOf(card), plan.skipped as LineEnd[])) };
    // The rest never gets to the tool.
    input = { ...(action.input as object), [field]: plan.values };
  }

  const confirmSecret = aiConfirmSecret();
  const parsed = tool.input.safeParse(input);
  const confirmation = mintConfirmToken({
    tool: tool.name,
    inputHash: hashInput(parsed.success ? parsed.data : input),
    actorUserId: actor.requestedByUserId,
    secret: confirmSecret,
  });
  const ctx = { actor, channel: "dashboard" as const, confirmation, actionId: action.id };
  return { result: await executeTool(tool, input, ctx, { auditSink: aiAuditSink, confirmSecret }), plan };
}

/* ----- a card with several lines ------------------------------------------- */

/** `values`: what goes on. `skipped`: why the others do not, with their own place on the card. */
type Plan = { values: unknown[]; skipped: (LineEnd | null)[] };

const labelsOf = ({ items = [] }: ActionCard) => items.map(({ label }) => label);
const valuesIn = (input: unknown, field: string) => (input as Record<string, unknown[]>)[field] ?? [];

function sameButForLines(seen: ActionCard, now: ActionCard): boolean {
  const internal = [seen, now].every(({ risk, recipients }) => risk !== "financial" && recipients.length === 0);
  return internal && besidesLines(seen) === besidesLines(now);
}
const besidesLines = ({ title, risk, lines, recipients, text, warning, undo }: ActionCard) =>
  fingerprintOf({ title, risk, lines, recipients, text, warning, undo });

/** Only a line that the person saw, left ticked, and that is still the same. */
function planOf(items: CardItem[], values: unknown[], now: Extract<PreparedAction, { ok: true }>, leaveOut: number[]): Plan {
  const key = (value: unknown) => JSON.stringify(value);
  const valuesNow = valuesIn(now.input, now.listIn!).map(key);
  const skipped = items.map((item, i): LineEnd | null => {
    if (item.leftOut) return { ended: "skipped", why: item.leftOut };
    if (leaveOut.includes(i)) return { ended: "skipped", why: "niet aangevinkt" };
    const itemNow = now.card.items?.[valuesNow.indexOf(key(values[i]))];
    if (itemNow && hashInput(itemNow) === hashInput(item)) return null;
    return { ended: "skipped", why: itemNow?.leftOut ?? "intussen veranderd" };
  });
  return { values: values.filter((_, i) => skipped[i] === null), skipped };
}

/**
 * What came of every line of the card. The model also gets the ids of what was not tried, so it can put
 * those on a new card. That one needs a yes again.
 */
function listOutcome(card: ActionCard, { values, skipped }: Plan, content: string, ran: LineEnd[] = values.map(() => ({ ended: "done" }))): Partial<Ended> {
  // A tool that tells of fewer lines than it got leaves us guessing about the others.
  let next = 0;
  const lines = skipped.map((line): LineEnd => line ?? ran[next++] ?? { ended: "unsure" });
  const words = `${card.title}: ${linesInWords(labelsOf(card), lines)}`;
  next = 0;
  const notTried = lines.flatMap((line, i) => {
    const value = skipped[i] ? undefined : values[next++];
    return line.ended === "not_tried" ? [value] : [];
  });
  return {
    ended: lines.some(({ ended }) => ended === "done") ? "done" : "failed",
    content: `${words}${notTried.length ? `\nNiet geprobeerd, voor een nieuwe kaart als de gebruiker daarom vraagt: ${JSON.stringify(notTried)}` : ""}\n\n${content}`,
    outcome: words,
    ...(notTried.length > 0 && { rest: `Zet de rest klaar van "${card.title}": alleen wat nog niet geprobeerd is.` }),
  };
}

/** Which lines the person took out, checked against the card. A string says what is wrong with it. */
export function checkTicks(card: ActionCard, leaveOut: readonly number[]): string | null {
  const count = card.items?.length ?? 0;
  if (leaveOut.some((place) => place >= count)) return "Deze regel staat niet op de kaart. Er is niets uitgevoerd.";
  if (card.items && whenTicked({ card, yes: "", sure: null }, leaveOut).goes.length === 0) return "Vink minstens één regel aan. Er is niets uitgevoerd.";
  return null;
}

/* ----- another text on the card -------------------------------------------- */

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

const besidesText = ({ title, risk, lines, items, recipients, warning, undo }: ActionCard) =>
  fingerprintOf({ title, risk, items, recipients, warning, undo, lines: lines.filter(({ label }) => label !== "Onderwerp") });
