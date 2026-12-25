/**
 * What the Messages API refuses, checked on one request by itself. Used by ./fake-claude.
 *
 * Every rule names the page of platform.claude.com/docs/en that states it. A rule that is not
 * in the documentation is not here either, so a request that passes can still be refused.
 */
export type Block = { type: string; [field: string]: unknown };
export type Message = { role: string; content: string | Block[]; [field: string]: unknown };
export type Schema = { [keyword: string]: unknown };
export type Tool = {
  name?: string;
  type?: string;
  input_schema?: Schema;
  strict?: boolean;
  defer_loading?: boolean;
  [field: string]: unknown;
};
export type RequestBody = {
  model: string;
  messages: Message[];
  max_tokens?: number;
  stream?: boolean;
  system?: string | Block[];
  tools?: Tool[];
  tool_choice?: { type: string; name?: string };
  thinking?: { type: string; display?: string | null; [field: string]: unknown };
  output_config?: { effort?: string; format?: { type: string; schema: Schema }; task_budget?: unknown };
  fallbacks?: "default" | Array<{ model: string; [field: string]: unknown }>;
  cache_control?: unknown;
  [field: string]: unknown;
};

/** The models the assistant uses. */
type Model = {
  /** `thinking: { type: "disabled" }`, up to effort "high". */
  thinkingOff: boolean;
  /** `tool_choice` "any" and "tool". */
  forcedTools: boolean;
  strict: { tools: number; optional: number; union: number };
  fallbacks: string[];
};
const MODELS: Record<string, Model> = {
  "claude-opus-5-6": {
    thinkingOff: false,
    forcedTools: false,
    strict: { tools: 256, optional: Infinity, union: Infinity },
    fallbacks: ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"],
  },
  "claude-sonnet-5-6": {
    thinkingOff: false,
    forcedTools: false,
    strict: { tools: 256, optional: Infinity, union: Infinity },
    fallbacks: ["claude-sonnet-5-5", "claude-sonnet-5"],
  },
  "claude-haiku-5-5": {
    thinkingOff: true,
    forcedTools: true,
    strict: { tools: 20, optional: 24, union: 16 },
    fallbacks: [],
  },
};
export const laterThanClaude55 = (model: string) => model !== "claude-haiku-5-5";
export const fallbacksOf = (model: string) => MODELS[model]?.fallbacks ?? [];

const PAGE = {
  request: "api/messages/create",
  errors: "api/errors",
  betas: "api/beta-headers",
  sampling: "api/migration-2026-10-21",
  deprecations: "about-claude/model-deprecations",
  thinking: "build-with-claude/thinking/reference/configuration",
  thinkingErrors: "build-with-claude/thinking-troubleshooting",
  effort: "build-with-claude/effort",
  tools: "agents-and-tools/tool-use/define-tools",
  toolErrors: "agents-and-tools/tool-use/async-tool-errors",
  toolSearch: "agents-and-tools/tool-use/tool-search-tool",
  toolCalls: "agents-and-tools/tool-use/handle-tool-calls",
  stopReasons: "build-with-claude/handling-stop-reasons",
  systemMessages: "build-with-claude/mid-conversation-system-messages",
  caching: "build-with-claude/prompt-caching",
  schemas: "build-with-claude/structured-outputs/schema-rules",
  laterSchemas: "build-with-claude/structured-outputs/later-models",
  patterns: "agents-and-tools/tool-use/troubleshooting-tool-use",
  fallbacks: "build-with-claude/refusals-and-fallback/server-side-fallback/requests",
  fallbackModels: "build-with-claude/refusals-and-fallback/reference/fallback-models",
  fallbackAnswers: "build-with-claude/refusals-and-fallback/server-side-fallback/responses",
};

export class BrokenRule extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export function refuse(where: string, rule: string, page: string, status = 400): never {
  throw new BrokenRule(`${where}: ${rule} [${page}]`, status);
}

/** Text as a string is short for one text block. */
export const blocksOf = (content: unknown): Block[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];

type Placed = { block: Block; at: string };
const placed = (content: unknown, at: string): Placed[] =>
  blocksOf(content).map((block, i) => ({ block, at: `${at}.${i}` }));

export function checkRequest(body: RequestBody, betas: string[]): void {
  const model = MODELS[body.model];
  if (!model) refuse("model", `"${body.model}" is not one of ${Object.keys(MODELS).join(", ")}`, PAGE.deprecations, 404);
  if (!Number.isInteger(body.max_tokens) || body.max_tokens! < 0) {
    refuse("max_tokens", "is required, a whole number of 0 or more", PAGE.request);
  }
  if (body.max_tokens! > 128_000) refuse("max_tokens", "this model writes at most 128,000 tokens", PAGE.thinking);
  for (const field of ["temperature", "top_p", "top_k"]) {
    if (body[field] !== undefined) refuse(field, "sampling settings are not accepted", PAGE.sampling);
  }
  if (!Array.isArray(body.messages)) refuse("messages", "is required", PAGE.request);
  checkBetas(body, betas);
  checkThinking(body, model);
  checkTools(body, betas, model);
  checkStrictSchemas(body, model);
  checkBreakpoints(body);
  checkFallbacks(body, betas, model);
  checkBlocks(body.messages);
  checkTurns(body.messages);
}

// ── Settings ───────────────────────────────────────────────────────────────

const FALLBACK_BETAS = ["server-side-fallback-2026-07-01", "server-side-fallback-2026-06-01"];
const TOOL_CHANGE_BETAS = ["inline-tools-2026-09-15", "mid-conversation-tool-changes-2026-07-01"];
const inMessages = (messages: Message[], type: string) =>
  messages.some((m) => blocksOf(m.content).some((b) => b.type === type));

/** Fields that only exist with one of these names in the `anthropic-beta` header. */
const BETA_FIELDS: Array<[field: string, used: (body: RequestBody) => unknown, betas: string[], page: string]> = [
  ["fallbacks", (b) => b.fallbacks, FALLBACK_BETAS, PAGE.fallbacks],
  ["messages (a fallback block)", (b) => inMessages(b.messages, "fallback"), FALLBACK_BETAS, PAGE.fallbackAnswers],
  ["thinking.block_binding", (b) => b.thinking?.block_binding, ["thinking-binding-controls-2026-08-01"], PAGE.errors],
  [
    'thinking.display "updates"',
    (b) => b.thinking?.display === "updates",
    ["thinking-display-updates-2026-08-18"],
    PAGE.thinking,
  ],
  [
    'thinking.display "titles"',
    (b) => b.thinking?.display === "titles",
    ["thinking-display-titles-2026-12-01"],
    PAGE.thinking,
  ],
  [
    "context_management",
    (b) => b.context_management,
    ["context-management-2025-06-27", "compact-2026-01-12"],
    PAGE.betas,
  ],
  [
    "output_config.task_budget",
    (b) => b.output_config?.task_budget,
    ["task-budgets-2026-03-13"],
    "build-with-claude/task-budgets",
  ],
  [
    "messages (output_config on a message)",
    (b) => b.messages.some((m) => m.output_config),
    ["mid-conversation-output-config-2026-07-01"],
    "build-with-claude/effort-per-message",
  ],
  [
    "messages (clear_at)",
    (b) => b.messages.some((m) => m.clear_at),
    ["mid-conversation-system-clear-at-2026-08-21"],
    PAGE.systemMessages,
  ],
  ["messages (tool_addition)", (b) => inMessages(b.messages, "tool_addition"), TOOL_CHANGE_BETAS, PAGE.systemMessages],
  ["messages (tool_removal)", (b) => inMessages(b.messages, "tool_removal"), TOOL_CHANGE_BETAS, PAGE.systemMessages],
];

/** The library adds these by itself: for `parse()`, and for its own way to fall back. */
const LIBRARY_BETAS = ["structured-outputs-2025-12-15", "fallback-credit-2026-07-01"];
const KNOWN_BETAS = new Set([...BETA_FIELDS.flatMap(([, , names]) => names), ...LIBRARY_BETAS]);

function checkBetas(body: RequestBody, betas: string[]) {
  const unknown = betas.find((name) => !KNOWN_BETAS.has(name));
  if (unknown) refuse("anthropic-beta", `unexpected value "${unknown}", it is not in the list of known names`, PAGE.betas);
  for (const [field, used, names, page] of BETA_FIELDS) {
    if (used(body) && !names.some((name) => betas.includes(name))) {
      refuse(field, `needs the beta header ${names.join(" or ")}`, page);
    }
  }
}

function checkThinking({ model: name, thinking, output_config }: RequestBody, model: Model) {
  const effort = output_config?.effort;
  if (effort !== undefined && !["low", "medium", "high", "xhigh", "max"].includes(effort)) {
    refuse("output_config.effort", `"${effort}" is not low, medium, high, xhigh or max`, PAGE.effort);
  }
  if (!thinking) return;
  const { type, display } = thinking;
  const off = type === "disabled" && model.thinkingOff;
  if (type !== "adaptive" && !off) refuse("thinking.type", `"${type}" is not supported by ${name}`, PAGE.thinking);
  if (off && (effort === "xhigh" || effort === "max")) {
    refuse("output_config.effort", `"${effort}" is not supported when thinking is disabled`, PAGE.errors);
  }
  if (thinking.budget_tokens !== undefined) {
    refuse("thinking.budget_tokens", "adaptive thinking takes no token budget, only an effort", PAGE.thinkingErrors);
  }
  if (off && display !== undefined) refuse("thinking.display", "does not go with disabled thinking", PAGE.thinking);
  if (display && !["summarized", "omitted", "updates", "titles"].includes(display)) {
    refuse("thinking.display", `"${display}" is not summarized or omitted`, PAGE.thinkingErrors);
  }
}

function checkFallbacks({ model: name, fallbacks }: RequestBody, betas: string[], model: Model) {
  if (!fallbacks) return;
  if (fallbacks === "default") {
    if (!betas.includes(FALLBACK_BETAS[0]!)) refuse("fallbacks", `"default" needs ${FALLBACK_BETAS[0]}`, PAGE.fallbacks);
    return;
  }
  if (fallbacks.length < 1 || fallbacks.length > 3) refuse("fallbacks", "a list has 1 to 3 models", PAGE.fallbacks);
  fallbacks.forEach((entry, i) => {
    if (!model.fallbacks.includes(entry.model)) {
      refuse(`fallbacks.${i}.model`, `"${entry.model}" may not take over from ${name}`, PAGE.fallbackModels);
    }
    if (fallbacks.findIndex((e) => e.model === entry.model) < i) {
      refuse(`fallbacks.${i}.model`, `"${entry.model}" is in the list twice`, PAGE.fallbacks);
    }
    const unknown = Object.keys(entry).find(
      (key) => !["model", "max_tokens", "thinking", "output_config", "speed"].includes(key),
    );
    if (unknown) refuse(`fallbacks.${i}.${unknown}`, "this field cannot differ per model", PAGE.fallbacks);
  });
}

// ── Tools ──────────────────────────────────────────────────────────────────

/** The names of all tools that a tool search, or a tool of our own, has put in the conversation. */
export function toolReferences(value: unknown): Set<string> {
  const names = new Set<string>();
  const walk = (v: unknown) => {
    if (v === null || typeof v !== "object") return;
    const { type, tool_name } = v as { type?: unknown; tool_name?: unknown };
    if (type === "tool_reference" && typeof tool_name === "string") names.add(tool_name);
    Object.values(v).forEach(walk);
  };
  walk(value);
  return names;
}

function checkTools({ model: name, tools = [], tool_choice, messages }: RequestBody, betas: string[], model: Model) {
  const names = new Set<string>();
  tools.forEach((tool, i) => {
    const own = !tool.type || tool.type === "custom";
    // A toolset of Anthropic has no name.
    if (own || tool.name !== undefined) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(tool.name ?? "")) {
        refuse(`tools.${i}.name`, `"${tool.name}" is not 1 to 128 letters, digits, _ or -`, PAGE.tools);
      }
      if (names.has(tool.name!)) refuse(`tools.${i}.name`, `Tool names must be unique: "${tool.name}"`, PAGE.toolErrors);
      names.add(tool.name!);
    }
    if (own && tool.input_schema?.type !== "object") {
      refuse(`tools.${i}.input_schema`, 'is required and has type "object"', PAGE.request);
    }
    if (tool.defer_loading && tool.cache_control) {
      refuse(`tools.${i}.cache_control`, "a tool with defer_loading cannot carry a breakpoint", PAGE.toolSearch);
    }
  });
  const addsTool = betas.includes(TOOL_CHANGE_BETAS[0]!) && inMessages(messages, "tool_addition");
  if (tools.length > 0 && tools.every((t) => t.defer_loading) && !addsTool) {
    refuse("tools", "At least one tool must have defer_loading=false", PAGE.toolSearch);
  }
  for (const reference of toolReferences(messages)) {
    if (!names.has(reference)) refuse("messages", `Tool reference '${reference}' not found in tools`, PAGE.toolSearch);
  }
  if (!model.forcedTools && (tool_choice?.type === "any" || tool_choice?.type === "tool")) {
    refuse("tool_choice", `type "${tool_choice.type}" is not supported by ${name}`, PAGE.tools);
  }
}

function checkStrictSchemas(body: RequestBody, model: Model) {
  const strict = (body.tools ?? []).flatMap((tool, i) => (tool.strict ? [{ tool, at: `tools.${i}.input_schema` }] : []));
  const count = { optional: 0, union: 0 };
  const later = laterThanClaude55(body.model);
  for (const { tool, at } of strict) checkSchema(tool.input_schema, at, later, count);
  if (body.output_config?.format) {
    checkSchema(body.output_config.format.schema, "output_config.format.schema", later, count);
  }
  const { tools, optional, union } = model.strict;
  if (strict.length > tools) refuse("tools", `${strict.length} strict tools, at most ${tools}`, PAGE.schemas);
  if (count.optional > optional) {
    refuse("tools", `${count.optional} optional parameters in strict schemas, at most ${optional}`, PAGE.schemas);
  }
  if (count.union > union) {
    refuse("tools", `${count.union} union parameters in strict schemas, at most ${union}`, PAGE.schemas);
  }
}

const NOT_IN_STRICT = new Set([
  ...["oneOf", "not", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"],
  ...["maxItems", "uniqueItems"],
]);

function checkSchema(value: unknown, at: string, later: boolean, count: { optional: number; union: number }): void {
  if (value === null || typeof value !== "object") return;
  const schema = value as Schema;
  for (const keyword of Object.keys(schema)) {
    if (NOT_IN_STRICT.has(keyword)) refuse(`${at}.${keyword}`, "is not supported in a strict schema", PAGE.schemas);
    if (later && (keyword === "nullable" || keyword.startsWith("x-"))) {
      refuse(`${at}.${keyword}`, "is not part of JSON Schema", PAGE.laterSchemas);
    }
  }
  if (Number(schema.minItems ?? 0) > 1) refuse(`${at}.minItems`, "can only be 0 or 1", PAGE.schemas);
  if (schema.anyOf && (schema.type || schema.properties)) {
    refuse(`${at}.anyOf`, "cannot stand next to type or properties", PAGE.schemas);
  }
  if (typeof schema.$ref === "string" && !schema.$ref.startsWith("#")) {
    refuse(`${at}.$ref`, "cannot point outside the schema", PAGE.schemas);
  }
  if (Array.isArray(schema.enum) && schema.enum.some((v) => v !== null && typeof v === "object")) {
    refuse(`${at}.enum`, "holds only strings, numbers, booleans or null", PAGE.schemas);
  }
  if (typeof schema.pattern === "string" && /\(\?<?[=!]|\\[1-9bB]/.test(schema.pattern)) {
    refuse(`${at}.pattern`, "has no lookaround, back reference or word boundary", PAGE.patterns);
  }

  const properties = (schema.properties ?? {}) as Record<string, Schema>;
  if ([schema.type].flat().includes("object") || schema.properties) {
    if (schema.additionalProperties !== false) refuse(at, "an object needs additionalProperties: false", PAGE.schemas);
  }
  const required = (schema.required ?? []) as string[];
  for (const [name, property] of Object.entries(properties)) {
    if (!required.includes(name)) count.optional += 1;
    if (property.anyOf || Array.isArray(property.type)) count.union += 1;
    checkSchema(property, `${at}.properties.${name}`, later, count);
  }
  checkSchema(schema.items, `${at}.items`, later, count);
  for (const keyword of ["anyOf", "allOf"]) {
    ((schema[keyword] ?? []) as Schema[]).forEach((s, i) => checkSchema(s, `${at}.${keyword}.${i}`, later, count));
  }
  for (const keyword of ["$defs", "definitions"]) {
    for (const [name, s] of Object.entries(schema[keyword] ?? {})) checkSchema(s, `${at}.${keyword}.${name}`, later, count);
  }
}

// ── Cache breakpoints ──────────────────────────────────────────────────────

function checkBreakpoints(body: RequestBody) {
  const ttlOf = (mark: unknown, at: string): string => {
    const { type, ttl = "5m" } = mark as { type?: string; ttl?: string };
    if (type !== "ephemeral") refuse(at, 'the only type is "ephemeral"', PAGE.caching);
    if (ttl !== "5m" && ttl !== "1h") refuse(at, `ttl "${ttl}" is not 5m or 1h`, PAGE.caching);
    return ttl;
  };
  const inOrder: Placed[] = [
    ...(body.tools ?? []).map((tool, i) => ({ block: tool as Block, at: `tools.${i}` })),
    ...placed(body.system, "system"),
    ...body.messages.flatMap((m, i) =>
      placed(m.content, `messages.${i}.content`).flatMap((p) => [
        ...(p.block.type === "tool_result" ? placed(p.block.content, `${p.at}.content`) : []),
        p,
      ]),
    ),
  ];
  const marks = inOrder
    .filter(({ block }) => block.cache_control)
    .map(({ block, at }) => ({ at: `${at}.cache_control`, ttl: ttlOf(block.cache_control, at) }));
  if (marks.length > 4) refuse(marks[4]!.at, "at most 4 cache breakpoints in a request", PAGE.caching);

  if (body.cache_control) {
    const ttl = ttlOf(body.cache_control, "cache_control");
    const last = inOrder.at(-1);
    if (last?.block.cache_control) {
      if (marks.at(-1)!.ttl !== ttl) refuse("cache_control", "the last block has another ttl", PAGE.caching);
    } else {
      if (marks.length === 4) refuse("cache_control", "no room next to 4 explicit breakpoints", PAGE.caching);
      marks.push({ at: "cache_control", ttl });
    }
  }
  const short = marks.findIndex((m) => m.ttl === "5m");
  const late = marks.find((m, i) => m.ttl === "1h" && short >= 0 && i > short);
  if (late) refuse(late.at, `a 1h breakpoint comes before every 5m one (${marks[short]!.at})`, PAGE.caching);
}

// ── Messages ───────────────────────────────────────────────────────────────

const isThinking = (block: Block | undefined) => block?.type === "thinking" || block?.type === "redacted_thinking";
const isServerResult = (block: Block | undefined) => /_tool_result$/.test(block?.type ?? "");

function checkBlocks(messages: Message[]) {
  messages.forEach((message, i) => {
    const { role } = message;
    if (!["user", "assistant", "system"].includes(role)) {
      refuse(`messages.${i}.role`, `"${role}" is not user, assistant or system`, PAGE.request);
    }
    for (const { block, at } of placed(message.content, `messages.${i}.content`)) {
      const inside = block.type === "tool_result" ? placed(block.content, `${at}.content`) : [];
      for (const { block: b, at: place } of [{ block, at }, ...(block.content === "" ? [] : inside)]) {
        if (b.type === "text" && !b.text) refuse(`${place}.text`, "has at least 1 character", PAGE.request);
      }
      if (block.type === "tool_result" && block.is_error) {
        if (!inside.length || block.content === "") {
          refuse(`${at}.content`, "content cannot be empty if `is_error` is true", PAGE.toolErrors);
        }
        if (inside.some((p) => p.block.type !== "text")) {
          refuse(`${at}.content`, "all content must be type `text` if `is_error` is true", PAGE.toolErrors);
        }
      }
      if (isThinking(block)) {
        if (role !== "assistant") refuse(at, "thinking blocks may only be in `assistant` messages", PAGE.thinkingErrors);
        if (block.cache_control) refuse(`${at}.cache_control`, "not on a thinking block", PAGE.thinkingErrors);
        if (block.type === "thinking" && !block.signature) {
          refuse(`${at}.signature`, "a thinking block comes back with its signature", PAGE.thinkingErrors);
        }
      }
    }
  });
  const last = messages.at(-1);
  if (last?.role === "assistant" && isThinking(blocksOf(last.content).at(-1))) {
    refuse(
      `messages.${messages.length - 1}`,
      "The final block in an assistant message cannot be `thinking`",
      PAGE.thinkingErrors,
    );
  }
}

/** Who speaks after whom, and every tool call followed by its result. */
function checkTurns(messages: Message[]) {
  // The service joins messages of the same role. A system message without content says nothing here.
  const turns: Array<{ role: string; at: string; blocks: Placed[] }> = [];
  messages.forEach(({ role, content }, i) => {
    const blocks = placed(content, `messages.${i}.content`);
    if (role === "system" && blocks.length === 0) return;
    if (turns.at(-1)?.role === role) turns.at(-1)!.blocks.push(...blocks);
    else turns.push({ role, at: `messages.${i}`, blocks });
  });

  turns.forEach((turn, i) => {
    const before = turns[i - 1];
    const after = turns[i + 1];
    if (turn.role === "assistant") {
      const answered = after?.role === "user" ? after.blocks.map(({ block }) => block.tool_use_id) : [];
      const open = turn.blocks.find(({ block }) => block.type === "tool_use" && !answered.includes(block.id));
      if (open) {
        refuse(
          open.at,
          `\`tool_use\` ids were found without \`tool_result\` blocks immediately after: ${open.block.id}`,
          PAGE.toolErrors,
        );
      }
    }
    if (turn.role === "user") checkResults(turn.blocks, before?.role === "assistant" ? before.blocks : []);
    if (turn.role === "system") {
      const follows = before?.role === "user" || isServerResult(before?.blocks.at(-1)?.block);
      if (!before) refuse(turn.at, "a system message cannot be the first message", PAGE.systemMessages);
      if (!follows) {
        refuse(turn.at, "a system message follows a user turn or the result of a server tool", PAGE.systemMessages);
      }
      if (after?.role === "user") {
        refuse(turn.at, "an assistant turn or nothing comes after a system message", PAGE.systemMessages);
      }
    }
  });
}

function checkResults(blocks: Placed[], answer: Placed[]) {
  const calls = answer.filter(({ block }) => block.type === "tool_use").map(({ block }) => block.id);
  const seen = new Set<unknown>();
  let other: Placed | undefined;
  for (const place of blocks) {
    const { block, at } = place;
    if (block.type !== "tool_result") {
      other ??= place;
      continue;
    }
    const id = block.tool_use_id;
    if (!calls.includes(id)) {
      refuse(at, `unexpected \`tool_use_id\`: the assistant turn before it has no call ${id}`, PAGE.toolErrors);
    }
    if (seen.has(id)) refuse(at, `each tool_use must have a single result: ${id}`, PAGE.toolErrors);
    if (other) refuse(at, `tool_result blocks come first, before ${other.at}`, PAGE.toolCalls);
    seen.add(id);
  }
  const finished = answer.map(({ block }) => block.tool_use_id);
  const waiting = answer.find(({ block }) => block.type === "server_tool_use" && !finished.includes(block.id));
  if (waiting && other) {
    refuse(
      other.at,
      `only tool results may follow while ${waiting.block.name} is waiting (${waiting.at})`,
      PAGE.stopReasons,
    );
  }
}
