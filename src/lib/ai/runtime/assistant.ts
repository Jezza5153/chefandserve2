/**
 * Owner-assistant orchestration — the thin glue a channel (dashboard route, later a
 * WhatsApp webhook / voice handler) calls. Resolves the acting identity, builds the
 * registry, and runs the agent (or executes a single confirmed action). The brain is
 * passed in by the channel so this stays independent of any specific LLM.
 */
import type { AiChannel, ToolContext, ToolResult } from "@/lib/ai/types";
import { resolveAiActor, resolveChefActor, resolveClientActor } from "@/lib/ai/runtime/actor";
import { aiAuditSink } from "@/lib/ai/runtime/audit-sink";
import { prepareAction, sameCard, type ActionCard } from "@/lib/ai/runtime/action-card";
import { mintConfirmToken, hashInput } from "@/lib/ai/runtime/confirm-token";
import { executeTool } from "@/lib/ai/runtime/execute";
import { runAgent, type AgentOutcome, type Brain, type Msg } from "@/lib/ai/runtime/agent";
import { buildRegistry, buildScopedRegistry } from "@/lib/ai/tools/index";
import { buildChefRegistry, buildClientRegistry } from "@/lib/ai/tools/portal-index";

export async function runOwnerAssistant(args: {
  userId: string;
  channel: AiChannel;
  messages: Msg[];
  brain: Brain;
  confirmSecret: string;
  reason?: string;
  /** Per-request dynamic context (page the owner is on + their remembered notes). Appended as a
   *  TRAILING system message — not folded into the brain's system prompt — so the static prefix
   *  (system prompt + tool defs) stays byte-stable across turns and pages, keeping it cacheable. */
  systemContext?: string;
}): Promise<AgentOutcome> {
  const actor = await resolveAiActor(args.userId);
  // Owner/super_admin get the full registry; other roles (planner, wave B1) get a
  // permission-scoped one so owner-only tools never reach their model context.
  const fullAccess = actor.requestedByRole === "owner" || actor.requestedByRole === "super_admin";
  const registry = fullAccess ? buildRegistry() : buildScopedRegistry(actor.effectivePerms);
  const ctx: ToolContext = {
    actor,
    channel: args.channel,
    ...(args.reason ? { reason: args.reason } : {}),
  };
  const messages = args.systemContext
    ? [...args.messages, { role: "system" as const, content: args.systemContext }]
    : args.messages;
  return runAgent({
    brain: args.brain,
    registry,
    messages,
    ctx,
    prepareAction,
    executeOptions: { auditSink: aiAuditSink, confirmSecret: args.confirmSecret },
  });
}

/**
 * CHEF portal assistant — read-only, own-scoped. Resolves the chef from the session user id
 * (the subject), runs the agent against the chef-only registry. Returns null when the account
 * has no chef profile (the route maps that to a friendly message). No confirm path needed (all
 * chef tools are reads), but the executor still audits every call.
 */
export async function runChefAssistant(args: {
  userId: string;
  channel: AiChannel;
  messages: Msg[];
  brain: Brain;
  confirmSecret: string;
  /** Dynamic per-request context (e.g. the time block) — trailing message, see runOwnerAssistant. */
  systemContext?: string;
}): Promise<AgentOutcome | null> {
  const actor = await resolveChefActor(args.userId);
  if (!actor) return null;
  const registry = buildChefRegistry();
  const ctx: ToolContext = { actor, channel: args.channel };
  const messages = args.systemContext
    ? [...args.messages, { role: "system" as const, content: args.systemContext }]
    : args.messages;
  return runAgent({
    brain: args.brain,
    registry,
    messages,
    ctx,
    executeOptions: { auditSink: aiAuditSink, confirmSecret: args.confirmSecret },
  });
}

/** KLANT portal assistant — read-only, own-scoped. Mirror of {@link runChefAssistant}. */
export async function runClientAssistant(args: {
  userId: string;
  channel: AiChannel;
  messages: Msg[];
  brain: Brain;
  confirmSecret: string;
  /** Dynamic per-request context (e.g. the time block) — trailing message, see runOwnerAssistant. */
  systemContext?: string;
}): Promise<AgentOutcome | null> {
  const actor = await resolveClientActor(args.userId);
  if (!actor) return null;
  const registry = buildClientRegistry();
  const ctx: ToolContext = { actor, channel: args.channel };
  const messages = args.systemContext
    ? [...args.messages, { role: "system" as const, content: args.systemContext }]
    : args.messages;
  return runAgent({
    brain: args.brain,
    registry,
    messages,
    ctx,
    executeOptions: { auditSink: aiAuditSink, confirmSecret: args.confirmSecret },
  });
}

/**
 * Carry out one action a person approved. The caller has claimed it, so this runs once, and only
 * when the facts on the card still hold. Signing and checking happen here with the stored input:
 * a browser never holds the signature.
 */
export async function runApprovedAction(args: {
  userId: string;
  channel: AiChannel;
  tool: string;
  input: unknown;
  card: ActionCard;
  confirmSecret: string;
}): Promise<ToolResult> {
  const actor = await resolveAiActor(args.userId);
  const tool = buildRegistry().get(args.tool);
  if (!tool) return { status: "error", error: "Deze actie bestaat niet meer. Er is niets uitgevoerd." };
  const now = await prepareAction(tool, args.input);
  if (!now.ok || !sameCard(now.card, args.card)) {
    const reason = now.ok ? "De gegevens zijn intussen veranderd. Vraag de assistent om het opnieuw klaar te zetten." : now.error;
    return { status: "error", error: `Er is niets uitgevoerd. ${reason}` };
  }
  const input = tool.input.safeParse(args.input);
  const confirmation = mintConfirmToken({
    tool: tool.name,
    inputHash: hashInput(input.success ? input.data : args.input),
    actorUserId: actor.requestedByUserId,
    secret: args.confirmSecret,
  });
  return executeTool(
    tool,
    args.input,
    { actor, channel: args.channel, confirmation },
    { auditSink: aiAuditSink, confirmSecret: args.confirmSecret },
  );
}
