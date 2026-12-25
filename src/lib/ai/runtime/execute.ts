/**
 * The gate. Every tool call — from any channel — passes through here, in order:
 *   1. validate inputs       (bad args never reach a handler)
 *   2. permission ceiling    (the assistant can never exceed the human's RBAC)
 *   3. confirmation gate      (outbound/financial actions, and with `askFirst` self ones, need a signed human "yes")
 *   4. run + audit            (invoked → completed/failed, always recorded)
 *
 * The audit sink and confirm secret are INJECTED so this module stays pure and
 * unit-testable with no DB, env, or LLM.
 */
import type { AiAuditEvent, AnyTool, RiskTier, ToolContext, ToolResult, ToolRunResult } from "@/lib/ai/types";
import { hashInput, mintConfirmToken, verifyConfirmToken } from "@/lib/ai/runtime/confirm-token";

export type ExecuteOptions = {
  auditSink: (event: AiAuditEvent) => Promise<void>;
  confirmSecret: string;
  now?: number;
  /** Ask for a yes on a "self" tool as well. */
  askFirst?: boolean;
};

const WEIGHT: readonly RiskTier[] = ["read", "self", "outbound", "financial"];

/**
 * How much this input weighs. `raise` of a tool can make it heavier, never lighter. When it cannot tell,
 * the input counts as the heaviest there is.
 */
export function riskOf(tool: AnyTool, input: unknown): RiskTier {
  if (!tool.raise) return tool.risk;
  let raised: RiskTier;
  try {
    raised = tool.raise(input) ?? tool.risk;
    if (!WEIGHT.includes(raised)) throw new Error("not a weight");
  } catch (err) {
    console.error(`[ai] ${tool.name} cannot weigh its input:`, errorMessage(err));
    raised = "financial";
  }
  return WEIGHT.indexOf(raised) > WEIGHT.indexOf(tool.risk) ? raised : tool.risk;
}

export async function executeTool(
  tool: AnyTool,
  rawInput: unknown,
  ctx: ToolContext,
  opts: ExecuteOptions,
): Promise<ToolResult> {
  let risk = tool.risk;
  const audit = (
    kind: AiAuditEvent["kind"],
    extra?: { reason?: string; resourceId?: string | null; detail?: Record<string, unknown> },
  ): Promise<void> =>
    opts.auditSink({
      kind,
      tool: tool.name,
      risk,
      actor: ctx.actor,
      channel: ctx.channel,
      ...(extra?.reason ? { reason: extra.reason } : {}),
      ...(extra && "resourceId" in extra ? { resourceId: extra.resourceId } : {}),
      ...(extra?.detail ? { detail: extra.detail } : {}),
    });

  // 1. validate inputs
  const parsed = tool.input.safeParse(rawInput);
  if (!parsed.success) {
    await audit("failed", { reason: "invalid_input", detail: { issues: parsed.error.issues } });
    const detail = parsed.error.issues.map((issue) => `${issue.path.join(".") || "invoer"}: ${issue.message}`).join("; ");
    return { status: "error", error: `Ongeldige invoer voor "${tool.title}".`, detail };
  }
  const input = parsed.data;
  risk = riskOf(tool, input);

  // 2. permission ceiling — the assistant inherits the human's RBAC and may not exceed it
  if (tool.permission) {
    const key = `${tool.permission.resource}.${tool.permission.action}`;
    if (!ctx.actor.effectivePerms.has(key)) {
      await audit("blocked", { reason: "perm_denied", detail: { permission: key } });
      return { status: "denied", reason: `Je hebt geen rechten voor "${tool.title}".` };
    }
  }

  // 3. confirmation gate — outbound + financial actions require a signed human "yes"
  if (risk === "outbound" || risk === "financial" || (risk === "self" && opts.askFirst)) {
    const tokenArgs = {
      tool: tool.name,
      inputHash: hashInput(input),
      actorUserId: ctx.actor.requestedByUserId,
      secret: opts.confirmSecret,
      ...(opts.now !== undefined ? { now: opts.now } : {}),
    };
    if (!ctx.confirmation) {
      const token = mintConfirmToken(tokenArgs);
      await audit("blocked", { reason: "needs_confirmation" });
      const summary = tool.describeAction ? tool.describeAction(input, ctx) : tool.title;
      return { status: "needs_confirmation", confirmation: { tool: tool.name, risk, summary, token } };
    }
    if (!verifyConfirmToken({ ...tokenArgs, token: ctx.confirmation })) {
      await audit("blocked", { reason: "bad_confirmation" });
      return {
        status: "denied",
        reason:
          "Bevestiging verlopen of ongeldig — vraag de AI om de actie opnieuw op te stellen. De gegevens kunnen inmiddels veranderd zijn, dus check ze nog even voor je bevestigt.",
      };
    }
  }

  // 4. run + audit
  await audit("invoked");
  let result: ToolRunResult;
  try {
    result = await tool.run(input, ctx);
  } catch (err) {
    await audit("failed", { reason: "exception", detail: { message: errorMessage(err) } });
    return { status: "error", error: `"${tool.title}" is niet gelukt: ${readable(tool, err)}` };
  }
  // What was done stays done, also when writing it down fails.
  const ids = risk === "read" ? [] : [...new Set([...(result.ids ?? []), ...idsIn(result.data), ...idsIn(input)])];
  const detail = {
    ...(ids.length > 0 && { ids }),
    ...(result.lines && { lines: result.lines.map((line) => line.ended) }),
    ...(ctx.actionId && { action: ctx.actionId }),
  };
  await audit("completed", {
    resourceId: extractResourceId(result.data) ?? result.ids?.[0] ?? null,
    ...(Object.keys(detail).length > 0 && { detail }),
  }).catch((err: unknown) => console.error(`[ai] audit of ${tool.name} failed:`, errorMessage(err)));
  return { status: "ok", ...result };
}

/** Every id under a name such as `id`, `chefId` or `hoursIds`: what an action was about. */
export function idsIn(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([name, v]) => (/(^id|Ids?)$/.test(name) ? [v].flat().filter((id) => typeof id === "string") : []));
}

function extractResourceId(data: unknown): string | null {
  if (data && typeof data === "object" && "id" in data) {
    const id = (data as { id: unknown }).id;
    if (typeof id === "string") return id;
  }
  return null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The reason for a person. Our own tools throw a plain `Error` with a Dutch sentence. Anything
 * else (the database, a supplier, a short code) is for the audit log only.
 */
function readable(tool: AnyTool, err: unknown): string {
  // The mail tools pass on the words of the mail service.
  if (tool.name.startsWith("email.")) return "de mail kon niet worden verstuurd.";
  const ours = err instanceof Error && err.name === "Error" && !("code" in err) && !("query" in err) && !err.cause;
  return ours && err.message.includes(" ") ? err.message : "er ging iets mis. Controleer eerst of er iets is veranderd.";
}
