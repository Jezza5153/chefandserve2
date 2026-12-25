/**
 * Core types of the assistant, for all four who can have it: owner, planner, chef and client.
 *
 * This module is intentionally PURE — no DB, no env, no Next, no LLM. It defines the contracts every
 * tool conforms to, so the whole assistant funnels through ONE gate (runtime/execute.ts) and ONE
 * audit trail.
 */
import type { ZodType } from "zod";

import type { UndoStep } from "@/lib/db/schema";
import type { AI_AREAS } from "@/lib/env";

/**
 * How consequential an action is. In the chat everything but `read` waits on a card for a yes.
 * - read      : pure information, no side effects.
 * - self      : changes only the person's own state (e.g. "set my reminder").
 * - outbound  : a side effect reaching a third party (e.g. email a chef).
 * - financial : moves money or is irreversible (approve hours, export payroll, delete).
 */
export type RiskTier = "read" | "self" | "outbound" | "financial";

/** A part of the work in which the assistant can be allowed to act (AI_ACTS). */
export type AiArea = (typeof AI_AREAS)[number];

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
  /** The row in `ai_actions` this runs for, for the audit log. */
  actionId?: string;
};

/** How one of several things ended. `not_tried`: the one before it went wrong, or the time was up. */
export type LineEnd = { ended: "done" | "skipped" | "unsure" | "not_tried"; why?: string };

export type ToolRunResult = {
  /** Structured result handed back to the brain / channel. */
  data: unknown;
  /** Short Dutch sentence describing what happened, safe to read back to the human. */
  summary: string;
  /**
   * The lists in `data` this answer is about, and how many rows there are of each. The model then reads
   * which part it has. "meer": there are more than these, and nobody counted them.
   */
  lists?: { field: string; total: number | "meer"; skipped?: number }[];
  /**
   * What puts it back, with the old values: one step per thing, of a kind in `runtime/undo/`. It is kept
   * with the action and goes neither to the model nor to the browser, except for the label: "het
   * telefoonnummer van Jo". So never an old value in a label.
   */
  undo?: UndoStep[];
  /** For a card with several lines: how each of them ended, in the order of the input. See `runLines`. */
  lines?: LineEnd[];
  /** Every row that was touched, for the audit log. The model does not get them. */
  ids?: string[];
  /**
   * Who the answer is about, when it names somebody without an id. The model does not get these either:
   * they say which chats have to go when somebody wants to be forgotten.
   */
  about?: string[];
};

export type ToolDef<I = unknown> = {
  /** Stable id, "resource.action" style, e.g. "hours.approve". */
  name: string;
  /** Dutch human label. */
  title: string;
  /** What the tool does — shown to the brain so it can choose it. */
  description: string;
  risk: RiskTier;
  /**
   * For a tool that weighs more with some inputs: a phone number runs at once, a rate asks twice. It can
   * only make the risk higher; anything lighter than `risk` counts for nothing. Look at `riskOf`.
   */
  raise?: (input: I) => "outbound" | "financial" | null;
  /** The supplier has to follow the shape of the input to the letter. Few tools can have this. */
  strict?: true;
  /** The right somebody needs for it. Null: only their own things, so having the tool is enough. */
  permission: ToolPermission | null;
  /** Runtime validation of the brain-supplied arguments. */
  input: ZodType<I>;
  /**
   * The name of the list in `data`, when `run` always gives all of it in a fixed order. The tool then also
   * takes `skip`, so that the model can read the rest of a list that is too long for one answer.
   */
  pages?: string;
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
  | ({ status: "ok" } & ToolRunResult)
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
