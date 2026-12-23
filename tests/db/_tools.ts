/** Use a tool of the assistant the way the model does. */
import assert from "node:assert/strict";

import { executeTool } from "@/lib/ai/runtime/execute";
import { buildRegistry } from "@/lib/ai/tools";
import { buildChefRegistry, buildClientRegistry } from "@/lib/ai/tools/portal-index";
import type { AiActor, AnyTool, ToolContext, ToolResult } from "@/lib/ai/types";
import { CATALOG } from "@/lib/rbac/catalog";

import { signIn } from "../_support/factories";

const lists = [buildRegistry(), buildChefRegistry(), buildClientRegistry()];
export const tools = new Map<string, AnyTool>(lists.flatMap((r) => r.list()).map((t) => [t.name, t]));

/** The owner, or a chef or client in the portal. A test makes the owner once. */
export async function actor(subject?: AiActor["subject"]): Promise<ToolContext> {
  const user = await signIn(subject ? { user: { kind: subject.kind } } : { role: "owner" });
  const effectivePerms = new Set(CATALOG.map((p) => p.key));
  return {
    channel: "dashboard",
    actor: { requestedByUserId: user.id, requestedByRole: "owner", paServiceUserId: user.id, effectivePerms, ...(subject ? { subject } : {}) },
  };
}

const opts = { auditSink: async () => {}, confirmSecret: "test-secret" };

/** Say yes when the tool asks, and give what comes out. */
export async function run(name: string, input: object, ctx: ToolContext): Promise<ToolResult> {
  const result = await executeTool(tools.get(name)!, input, ctx, opts);
  if (result.status !== "needs_confirmation") return result;
  return executeTool(tools.get(name)!, input, { ...ctx, confirmation: result.confirmation.token }, opts);
}

/** The answer as the model reads it. */
export async function ask<T = Record<string, unknown>>(name: string, input: object, ctx: ToolContext): Promise<{ data: T; summary: string }> {
  const result = await run(name, input, ctx);
  assert.equal(result.status, "ok", `${name}: ${JSON.stringify(result)}`);
  const { data, summary } = result as { data: unknown; summary: string };
  return { data: JSON.parse(JSON.stringify(data)) as T, summary };
}

/** Why the tool refused. */
export async function refusal(name: string, input: object, ctx: ToolContext): Promise<string> {
  const result = await run(name, input, ctx);
  assert.equal(result.status, "error", `${name}: ${JSON.stringify(result)}`);
  return (result as { error: string }).error;
}
