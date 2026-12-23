/**
 * Core types of the assistant, for all four who can have it: owner, planner, chef and client.
 *
 * This module is intentionally PURE — no DB, no env, no Next, no LLM. It defines the contracts every
 * tool conforms to, so the whole assistant funnels through ONE gate (runtime/execute.ts) and ONE
 * audit trail.
 */
import type { ZodType } from "zod";

/**
 * How consequential an action is. In the chat everything but `read` waits on a card for a yes.
 * - read      : pure information, no side effects.
 * - self      : changes only the person's own state (e.g. "set my reminder").
 * - outbound  : a side effect reaching a third party (e.g. email a chef).
 * - financial : moves money or is irreversible (approve hours, export payroll, delete).
 */
export type RiskTier = "read" | "self" | "outbound" | "financial";

/** For the audit trail. The chat on our own pages is "dashboard", in the office and in the portals. */
export type AiChannel = "dashboard" | "whatsapp" | "voice";

/**
 * Who the assistant is acting for. The assistant NEVER has its own authority — it
 * borrows the requesting human's permission ceiling and can never exceed it.
 */
export type AiActor = {
  /** The human giving the instruction. Recorded as `requestedBy` in the delegation audit. */
  requestedByUserId: string;
  /** That human's role, e.g. "owner" or "chef". */
  requestedByRole: string;
  /** Whose audit rows these are: the same human, until the assistant gets an account of its own. */
  paServiceUserId: string;
  /** The human's effective permission keys ("resource.action"). This is the assistant's ceiling. */
  effectivePerms: ReadonlySet<string>;
  /**
   * For the chef/klant portal assistants: the entity the caller IS. Their scoped tools read
   * ONLY this entity's data (the "auth IS the lookup" rule) — the model never supplies an id.
   * Undefined for the office, where the rights of the person count instead.
   */
  subject?: { kind: "chef" | "client"; entityId: string };
};

export type ToolPermission = { resource: string; action: string };

export type ToolContext = {
  actor: AiActor;
  channel: AiChannel;
  /** Signed token proving the human confirmed THIS exact action. Absent on the first attempt. */
  confirmation?: string;
  /** Free-text intent the human expressed, recorded in the delegation audit. */
  reason?: string;
};

export type ToolRunResult = {
  /** Structured result handed back to the brain / channel. */
  data: unknown;
  /** Short Dutch sentence describing what happened, safe to read back to the human. */
  summary: string;
};

export type ToolDef<I = unknown> = {
  /** Stable id, "resource.action" style, e.g. "hours.approve". */
  name: string;
  /** Dutch human label. */
  title: string;
  /** What the tool does — shown to the brain so it can choose it. */
  description: string;
  risk: RiskTier;
  /** The right somebody needs for it. Null: only their own things, so having the tool is enough. */
  permission: ToolPermission | null;
  /** Runtime validation of the brain-supplied arguments. */
  input: ZodType<I>;
  /** Builds the confirmation sentence for whatever waits for a yes. Falls back to `title`. */
  describeAction?: (input: I, ctx: ToolContext) => string;
  /** The actual work. Assumed to perform its own DB transaction + business audit row where needed. */
  run: (input: I, ctx: ToolContext) => Promise<ToolRunResult>;
};

/** Heterogeneous tool storage (the registry holds tools of many input shapes). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDef<any>;

export type ConfirmationRequest = {
  tool: string;
  risk: RiskTier;
  /** What will happen if confirmed. */
  summary: string;
  /** Opaque signed token that lets exactly this action through. Never sent to the browser. */
  token: string;
};

export type ToolResult =
  | { status: "ok"; data: unknown; summary: string }
  | { status: "needs_confirmation"; confirmation: ConfirmationRequest }
  | { status: "denied"; reason: string }
  /** `error` is for a person; `detail` is for the model only: which field is wrong, and why. */
  | { status: "error"; error: string; detail?: string };

/** One audit signal emitted by the executor. The real sink maps these to `audit_log` rows. */
export type AiAuditEvent = {
  kind: "invoked" | "completed" | "blocked" | "failed";
  tool: string;
  risk: RiskTier;
  actor: AiActor;
  channel: AiChannel;
  /** Why it was blocked/failed (e.g. "perm_denied", "needs_confirmation", "invalid_input"). */
  reason?: string;
  resourceId?: string | null;
  detail?: Record<string, unknown>;
};

export type AiAuditSink = (event: AiAuditEvent) => Promise<void>;
