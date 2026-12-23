/**
 * The assistant's tools as a model receives them: complete, clear, and the same every time.
 *
 * All definitions lie in ./golden/claude-tools.json, so a changed text is seen in review.
 * Renew that file after a change on purpose, with this test file as `<file>`:
 *   UPDATE_GOLDEN=1 npx tsx --tsconfig tsconfig.smoke.json --require ./tests/_support/preload.ts --test <file>
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import type { ZodTypeAny } from "zod";
import { z } from "zod";

import { executeTool, riskOf } from "@/lib/ai/runtime/execute";
import {
  claudeToolDefinitions,
  fromClaudeName,
  isStrict,
  LIST_LIMITS,
  STRICT_LIMITS,
  toClaudeName,
} from "@/lib/ai/runtime/tool-definitions";
import { zodToJsonSchema, type JsonSchema } from "@/lib/ai/runtime/zod-schema";
import { ACTING, buildRegistry, buildScopedRegistry } from "@/lib/ai/tools";
import { areaIsOn } from "@/lib/ai/tools/acting/area";
import { buildChefRegistry, buildClientRegistry } from "@/lib/ai/tools/portal-index";
import { defineTool } from "@/lib/ai/tools/registry";
import type { AiAuditEvent, AnyTool, RiskTier } from "@/lib/ai/types";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";
import { AI_AREAS, env } from "@/lib/env";

const GOLDEN = join("tests", "unit", "golden", "claude-tools.json");
const lists: Record<string, AnyTool[]> = {
  owner: buildRegistry().list(),
  chef: buildChefRegistry().list(),
  client: buildClientRegistry().list(),
};
const all = Object.values(lists).flat();
/** As it is when the assistant may act everywhere. */
const everything = buildRegistry(AI_AREAS).list();
const owner = new Map(lists.owner!.map((t) => [t.name, t]));

type Field = { path: string; zod: ZodTypeAny; json: JsonSchema; required: boolean };
function fieldsOf(tool: AnyTool, strict = false): Field[] {
  const shape = (tool.input as unknown as { shape: Record<string, ZodTypeAny> }).shape;
  const json = zodToJsonSchema(tool.input as ZodTypeAny, { strict });
  return Object.entries(shape).map(([name, zod]) => ({
    path: `${tool.name}.${name}`,
    zod,
    json: (json.properties as Record<string, JsonSchema>)[name]!,
    required: ((json.required as string[] | undefined) ?? []).includes(name),
  }));
}

// ── The converter ──────────────────────────────────────────────────────────

test("a field keeps its description, its limits and its kind", () => {
  const schema = z.object({
    note: z.string().max(200).optional().describe("Wat er besproken is"),
    limit: z.number().int().min(1).max(25).describe("Hoeveel").optional(),
    rate: z.number().positive(),
    day: z.string().date(),
    mail: z.string().email(),
    time: z.string().regex(/^\d{2}:\d{2}$/).describe("Tijd"),
    tags: z.array(z.string()).min(1).max(5),
    who: z.enum(["chef", "client"]).nullable().describe("Voor wie"),
    end: z.string().nullable(),
    days: z.number().int().default(30).describe("Dagen terug"),
  });
  assert.deepEqual(zodToJsonSchema(schema), {
    type: "object",
    properties: {
      rate: { type: "number", exclusiveMinimum: 0, description: "Meer dan 0." },
      day: { type: "string", format: "date", description: "Datum als JJJJ-MM-DD." },
      mail: { type: "string", format: "email", description: "Een e-mailadres." },
      time: { type: "string", pattern: "^\\d{2}:\\d{2}$", description: "Tijd. Vorm: ^\\d{2}:\\d{2}$." },
      tags: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5, description: "1 t/m 5 in de lijst." },
      who: { anyOf: [{ type: "string", enum: ["chef", "client"] }, { type: "null" }], description: "Voor wie." },
      end: { type: ["string", "null"] },
      note: { type: "string", maxLength: 200, description: "Wat er besproken is. Hoogstens 200 tekens." },
      limit: { type: "integer", minimum: 1, maximum: 25, description: "Hoeveel. 1 t/m 25." },
      days: { type: "integer", default: 30, description: "Dagen terug. Standaard: 30." },
    },
    additionalProperties: false,
    required: ["rate", "day", "mail", "time", "tags", "who", "end"],
  });
});

test("a strict schema says a limit in words only", () => {
  const schema = z.object({
    score: z.number().int().min(0).max(100),
    text: z.string().min(1).max(1000),
    fields: z.array(z.string().min(1)).min(1).max(5),
  });
  assert.deepEqual(zodToJsonSchema(schema, { strict: true }).properties, {
    score: { type: "integer", description: "0 t/m 100." },
    text: { type: "string", description: "1 t/m 1000 tekens." },
    fields: {
      type: "array",
      items: { type: "string", description: "Niet leeg." },
      minItems: 1,
      description: "1 t/m 5 in de lijst.",
    },
  });
});

test("a kind of field that the converter does not know still says what it is for", () => {
  assert.deepEqual(zodToJsonSchema(z.union([z.string(), z.number()]).describe("Getal of tekst")), {
    description: "Getal of tekst.",
  });
});

// ── The list for Claude ────────────────────────────────────────────────────

test("every tool name goes to Claude and comes back the same", () => {
  for (const { name } of all) {
    assert.match(toClaudeName(name), /^[a-zA-Z0-9_-]{1,64}$/);
    assert.equal(fromClaudeName(toClaudeName(name)), name);
  }
  assert.equal(new Set(all.map((t) => toClaudeName(t.name))).size, all.length);
  for (const doubtful of ["hours", "hours.a.b", "hours._approve", "hours_.approve", "hours.ap__prove", "h.".padEnd(64, "x")]) {
    assert.throws(() => toClaudeName(doubtful), /past niet/);
  }
});

test("the definitions are those of the golden file, in whatever order the tools come", () => {
  const build = (order: (tools: AnyTool[]) => AnyTool[]) =>
    `${JSON.stringify(
      Object.fromEntries(Object.entries(lists).map(([who, tools]) => [who, claudeToolDefinitions(order(tools))])),
      null,
      2,
    )}\n`;
  const now = build((tools) => tools);
  assert.equal(build((tools) => [...tools].reverse()), now);

  if (process.env.UPDATE_GOLDEN === "1") writeFileSync(GOLDEN, now);
  assert.ok(existsSync(GOLDEN), "no golden file yet: see the top of this file");
  // Written by another process, so this also shows that two processes give the same bytes.
  if (readFileSync(GOLDEN, "utf8") !== now) {
    const before = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, { name: string }[]>;
    const after = JSON.parse(now) as typeof before;
    for (const who of Object.keys(after)) {
      const old = new Map((before[who] ?? []).map((t) => [t.name, t]));
      for (const t of after[who]!) assert.deepEqual(t, old.get(t.name), `${t.name}: see the top of this file`);
      assert.deepEqual(after[who]!.map((t) => t.name), [...old.keys()]);
    }
    assert.fail("same definitions, other bytes: see the top of this file");
  }
});

test("the strict tools fit in one request to Claude", () => {
  const strict = claudeToolDefinitions(everything).filter((t) => t.strict);
  assert.deepEqual(strict.map((t) => fromClaudeName(t.name)).sort(), everything.filter(isStrict).map((t) => t.name).sort());

  const params = strict.flatMap((t) => {
    const required = (t.input_schema.required as string[] | undefined) ?? [];
    return Object.entries(t.input_schema.properties as Record<string, JsonSchema>).map(([name, json]) => ({
      optional: !required.includes(name),
      union: "anyOf" in json || Array.isArray(json.type),
    }));
  });
  assert.ok(strict.length <= STRICT_LIMITS.tools, `${strict.length} strict tools`);
  assert.ok(params.filter((p) => p.optional).length <= STRICT_LIMITS.optional);
  assert.ok(params.filter((p) => p.union).length <= STRICT_LIMITS.union);

  const text = JSON.stringify(strict);
  for (const refused of ["minimum", "maximum", "exclusiveMinimum", "minLength", "maxLength", "pattern", "maxItems"]) {
    assert.ok(!text.includes(`"${refused}":`), refused);
  }
});

test("every tool that acts on others is strict, or named here with the reason", () => {
  const without: Record<string, string> = {
    "chefs.create": "no place left: sends nothing, and somebody says yes to every field",
    "clients.create": "no place left: sends nothing, and somebody says yes to every field",
    "clients.save_contact": "no place left: sends nothing, and the card shows the old and the new address",
    "contacts.log": "no place left: writes a note for the office only",
    "intake.convert": "no place left: sends nothing, and a second time changes nothing",
    "roster.autofill": "no place left: makes concepts only",
    "roster.copy_last_week": "no place left: makes concepts only",
    "shifts.create": "its optional fields alone do not fit next to the others",
    "shifts.update": "its optional fields alone do not fit next to the others",
  };
  const acting = lists.owner!.filter((t) => t.risk === "outbound" || t.risk === "financial").map((t) => t.name);
  assert.deepEqual(acting.filter((name) => !isStrict(owner.get(name)!)).sort(), Object.keys(without).sort());
});

// ── The words ──────────────────────────────────────────────────────────────

test("every field of every tool arrives with its words, its kind and its duty", () => {
  for (const { path, zod, json, required } of all.flatMap((t) => fieldsOf(t, isStrict(t)))) {
    assert.ok(json.type ?? json.anyOf, `${path}: the converter does not know this kind of field`);
    assert.equal(required, !zod.isOptional(), path);
    assert.ok(zod.description, `${path} does not say what it is for`);
    assert.ok((json.description as string).startsWith(zod.description), path);
  }
});

/** Every limit of a field and of what is in its list, as it must stand in the description. */
function limitsOf(zod: ZodTypeAny, json: JsonSchema): { missing: string[]; found: number } {
  type Def = {
    innerType?: ZodTypeAny;
    type?: ZodTypeAny;
    checks?: { kind: string; value?: number; regex?: RegExp }[];
    minLength?: { value: number } | null;
    maxLength?: { value: number } | null;
  };
  const def = (zod as unknown as { _def: Def })._def;
  if (def.innerType) return limitsOf(def.innerType, json);
  const words: Record<string, string> = { int: "", date: "JJJJ-MM-DD", datetime: "ISO", email: "e-mailadres", uuid: "uuid" };
  const wanted = (def.checks ?? []).map(({ kind, value, regex }) =>
    value === 1 && kind === "min" && json.type === "string" ? /Niet leeg|1 t\/m/ : String(value ?? regex?.source ?? words[kind] ?? `the words for ${kind}`),
  );
  for (const size of [def.minLength, def.maxLength]) if (size) wanted.push(String(size.value));
  const text = (json.description as string | undefined) ?? "";
  const missing = wanted.filter((w) => (w instanceof RegExp ? !w.test(text) : !text.includes(w))).map(String);
  const inList = def.type ? limitsOf(def.type, json.items as JsonSchema) : { missing: [], found: 0 };
  return { missing: [...missing, ...inList.missing], found: wanted.length + inList.found };
}

test("every limit of every tool stands in the words, also where a strict tool drops the keyword", () => {
  let found = 0;
  for (const { path, zod, json } of all.flatMap((t) => fieldsOf(t, isStrict(t)))) {
    const limits = limitsOf(zod, json);
    assert.deepEqual(limits.missing, [], path);
    found += limits.found;
  }
  assert.ok(found > 100, `only ${found} limits checked`);
});

test("an empty id means everybody in a lookup, and is refused by a tool that sends", () => {
  const accepts = (name: string, input: object) => owner.get(name)!.input.safeParse(input).success;
  for (const name of ["onboarding.request_missing", "chefs.send_availability_reminder"]) {
    assert.ok(accepts(name, {}), name);
    assert.ok(!accepts(name, { chefId: "" }), name);
  }
  assert.ok(accepts("onboarding.missing", { chefId: "" }));
  assert.ok(accepts("client_onboarding.missing", { clientId: "" }));
  assert.ok(accepts("chefs.match_requirement", { roleNeeded: "sous_chef", clientId: "" }));
});

test("a reason that a client or chef will read says so to the assistant", () => {
  const words = (name: string, field: string) => fieldsOf(owner.get(name)!).find((f) => f.path === `${name}.${field}`)!.zod.description!;
  assert.match(words("hours.reject", "reason"), /chef en de klant lezen/);
  assert.match(words("clients.decide_shift_request", "decisionNotes"), /klant leest.*ook de chefs/);
});

test("an optional number says what is used without it", () => {
  const silent = all
    .flatMap((t) => fieldsOf(t))
    .filter((f) => !f.required && f.zod.description && /limit$|days$|hours$|weeks$/i.test(f.path))
    .filter((f) => !/standaard|weglaten =/i.test(f.zod.description!));
  assert.deepEqual(silent.map((f) => f.path), []);
});

test("every tool says what it does, and names only tools that exist beside it", () => {
  const planner = buildScopedRegistry(new Set(ROLE_GRANTS.planner)).list();
  assert.ok(planner.length > 40 && planner.length < lists.owner!.length);
  const areas = [...new Set(all.map((t) => t.name.split(".")[0]))].join("|");
  for (const tools of [...Object.values(lists), planner]) {
    const names = new Set(tools.map((t) => t.name));
    for (const t of tools) {
      assert.ok(t.description.length >= 80, `${t.name}: too short to choose by`);
      const words = [t.description, ...fieldsOf(t).map((f) => f.zod.description ?? "")].join(" ");
      for (const [named] of words.matchAll(new RegExp(`\\b(?:${areas})\\.[a-z][a-z_]+`, "g"))) {
        assert.ok(names.has(named), `${t.name} sends the model to ${named}`);
      }
    }
  }
});

/** Tools an owner's question could mean equally well. */
const LOOKALIKES = [
  ["chefs.find", "chefs.match_requirement"],
  ["clients.find", "clients.stil"],
  ["shifts.find", "planner.cockpit", "roster.overview"],
  ["shifts.suggest_chefs", "chefs.match_requirement", "shifts.interested_chefs"],
  ["chefs.dossier", "chefs.work_summary", "chefs.intel_snapshot"],
  ["clients.dossier", "clients.history", "clients.intel_snapshot"],
  ["clients.history", "clients.health"],
  ["chefs.feedback", "ratings.trends"],
  ["chefs.trends", "chefs.at_risk"],
  ["chefs.at_risk", "clients.stil"],
  ["chefs.history_at_client", "match.intel"],
  ["chefs.profile_completeness", "onboarding.missing"],
  ["onboarding.missing", "client_onboarding.missing"],
  ["onboarding.request_missing", "chefs.request_profile_data"],
  ["chefs.reachability", "contacts.timeline"],
  ["clients.reachability", "contacts.timeline"],
  ["chefs.enrich_from_cv", "chefs.pending_cv_suggestions"],
  ["planner.cockpit", "briefing.daily", "escalations.list"],
  ["escalations.list", "risks.scan"],
  ["watchdog.findings", "chefs.at_risk"],
  ["agenda.vandaag", "reminders.list"],
  ["agenda.remember", "reminders.create", "memory.remember"],
  ["contacts.log", "agenda.remember"],
  ["knowledge.search", "chefs.dossier"],
  ["clients.shift_requests", "chefs.list_profile_changes"],
  ["clients.shift_requests", "escalations.list"],
  ["placements.cancel", "clients.decide_shift_request"],
  ["shifts.create", "shifts.update"],
  ["intake.list", "inbound.list"],
  ["inbound.list", "email.status"],
  ["system.health", "email.status"],
  ["invoicing.open", "invoicing.unbilled"],
  ["chefs.uitbetalingen", "payroll.read"],
  ["hours.list_awaiting_approval", "clients.signoff_backlog"],
  ["business.overview", "reports.platform_kpi"],
  ["documents.expiring", "documents.list_for_chef"],
  ["documents.expiring", "documents.to_review"],
  ["clients.contacts", "clients.save_contact"],
  ["chefs.create", "clients.create"],
  ["clients.overpromise", "reports.planned_vs_actual"],
  ["roster.autofill", "roster.copy_last_week"],
  ["email.send", "email.send_to_chef"],
  ["email.send", "email.send_to_client"],
  ["email.send_to_client", "placements.reply"],
  ["rates.card", "shifts.margin"],
];

/** A description first says what the tool is for, then from "Niet voor ..." what it is not for. */
function parts(name: string): { use: string; not: string } {
  const { description } = owner.get(name)!;
  const at = description.search(/\bNiet (voor|om|als)\b/);
  return at < 0 ? { use: description, not: "" } : { use: description.slice(0, at), not: description.slice(at) };
}

test("where two tools look alike, each says when to use the other", () => {
  const silent = LOOKALIKES.flatMap((group) =>
    group
      .filter((name) => !group.some((other) => other !== name && parts(name).not.includes(other)))
      .map((name) => `${name} (${group.join(", ")})`),
  );
  assert.deepEqual(silent, []);
});

test("the owners' own words lead to the right tool", () => {
  const words: [word: RegExp, tools: string[]][] = [
    [/\bjarig\b/, ["chefs.momenten"]],
    [/jubileum\b/, ["chefs.momenten"]],
    [/\bverlopen certificaat\b/, ["documents.expiring"]],
    [/\baf te zeggen\b|\bafzeg(t|gen)\b/, ["clients.decide_shift_request", "clients.shift_requests", "escalations.list", "placements.cancel"]],
    [/\binvallen\b/, ["chefs.match_requirement", "escalations.list", "shifts.suggest_chefs"]],
  ];
  for (const [word, tools] of words) {
    assert.deepEqual([...owner.keys()].filter((name) => word.test(parts(name).use)).sort(), tools, String(word));
  }
});

// ── What the list may hold ─────────────────────────────────────────────────

test("no tool changes who may read a mailbox", () => {
  const names = everything.map((t) => t.name).filter((name) => name.startsWith("inboxes."));
  assert.deepEqual(names, ["inboxes.list"]);
  assert.equal(owner.get("inboxes.list")!.risk, "read");
});

test("the list stays short enough, also when the assistant may act everywhere", () => {
  const definitions = claudeToolDefinitions(everything);
  assert.ok(definitions.length <= LIST_LIMITS.tools, `${definitions.length} tools: let another one grow instead`);
  const size = JSON.stringify(definitions).length;
  assert.ok(size <= LIST_LIMITS.characters, `${size} characters: say it shorter`);
});

const made = (name: string, more: Partial<AnyTool> = {}): AnyTool => ({
  ...defineTool({
    name,
    title: "Proef",
    description: "Alleen in deze proef. ".repeat(4),
    risk: "self",
    permission: null,
    input: z.object({ rate: z.number().optional().describe("Tarief") }),
    run: async () => ({ data: null, summary: "Gedaan." }),
  }),
  ...more,
});

test("a tool that says it itself is strict too", () => {
  const [plain, strict] = claudeToolDefinitions([made("proef.een"), made("proef.twee", { strict: true })]);
  assert.deepEqual([plain!.strict, strict!.strict], [undefined, true]);
});

test("an input can only make a tool weigh more", () => {
  const raise = (to: RiskTier | null) => (({ rate }: { rate?: number }) => (rate ? to : null)) as AnyTool["raise"];
  const weigh = (risk: RiskTier, to: RiskTier | null, input = { rate: 5 } as object) => riskOf(made("proef.een", { risk, raise: raise(to) }), input);
  assert.equal(weigh("self", "financial"), "financial");
  assert.equal(weigh("self", "outbound"), "outbound");
  assert.equal(weigh("self", "financial", {}), "self");
  assert.equal(weigh("financial", "outbound"), "financial", "never lighter");
  assert.equal(weigh("outbound", "self"), "outbound", "never lighter");
  assert.equal(weigh("financial", "read"), "financial", "never lighter");
});

test("what cannot be weighed counts as the heaviest", (t) => {
  t.mock.method(console, "error", () => {});
  const raise = () => {
    throw new Error("no idea");
  };
  assert.equal(riskOf(made("proef.een", { raise }), {}), "financial");
  for (const odd of ["Financial", 3, Promise.resolve("outbound")]) assert.equal(riskOf(made("proef.een", { raise: () => odd as never }), {}), "financial");
});

test("the tools of an area are there when AI_ACTS names it, and what they replace goes then", (t) => {
  const { AI_ACTS } = env;
  const area = ACTING.hours;
  const before = { tools: [...area.tools], replaces: [...area.replaces] };
  t.after(() => {
    env.AI_ACTS = AI_ACTS;
    Object.assign(area, before);
  });
  const old = "hours.send_reminder";
  area.tools.push(made("proef.uren", { permission: { resource: "hours", action: "approve" } }));
  area.replaces.push(old);
  const has = (name: string) => [buildRegistry(), buildScopedRegistry(new Set(["hours.approve", "reminders.write"]))].map((r) => Boolean(r.get(name)));

  for (const off of [undefined, "", "planning,office"]) {
    env.AI_ACTS = off;
    assert.deepEqual([has("proef.uren"), has(old), areaIsOn("hours")], [[false, false], [true, true], false], `AI_ACTS=${off}`);
  }
  env.AI_ACTS = "planning, hours";
  assert.deepEqual([has("proef.uren"), has(old), areaIsOn("hours")], [[true, true], [false, false], true]);
  // The right of the person still counts.
  assert.equal(buildScopedRegistry(new Set(["hours.read"])).get("proef.uren"), undefined);
});

test("with every area off the list is the one of before", () => {
  assert.deepEqual(buildRegistry([]).list().map((t) => t.name), lists.owner!.map((t) => t.name));
});

test("the gate before a tool weighs the input itself, and the log says how much", async () => {
  const log: Pick<AiAuditEvent, "kind" | "risk">[] = [];
  const tool = made("proef.een", { raise: ({ rate }: { rate?: number }) => (rate ? "financial" : null) });
  const actor = { requestedByUserId: "u", requestedByRole: "owner", paServiceUserId: "u", effectivePerms: new Set<string>() };
  const gate = { confirmSecret: "test-secret", auditSink: async ({ kind, risk }: AiAuditEvent) => void log.push({ kind, risk }) };
  const ends = async (input: object) => (await executeTool(tool, input, { actor, channel: "dashboard" }, gate)).status;
  assert.deepEqual([await ends({}), await ends({ rate: 5 })], ["ok", "needs_confirmation"]);
  assert.deepEqual(log.at(-1), { kind: "blocked", risk: "financial" });
});
