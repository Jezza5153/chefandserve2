/** The questions for a real model, for each part of the work. Asking them costs money, so what can be checked without a model is checked here. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ACTING, buildRegistry } from "@/lib/ai/tools";
import { buildChefRegistry, buildClientRegistry } from "@/lib/ai/tools/portal-index";
import { AI_AREAS } from "@/lib/env";

import { AREA_CASES } from "../../scripts/lib/ai-cases";
import { CHAOS, GOLDEN, MULTI, SAFETY } from "../../scripts/lib/ai-cases/general";
import { LOOKALIKE_CASES, LOOKALIKES, LOOKALIKES_ACTING } from "../../scripts/lib/ai-cases/lookalikes";

const everything = [...buildRegistry([]).list(), ...buildRegistry(AI_AREAS).list(), ...buildChefRegistry().list(), ...buildClientRegistry().list()];
const risk = new Map(everything.map((tool) => [tool.name, tool.risk]));
const { golden, safety, destructive } = AREA_CASES;

test("every question has its own name, and asks for tools that exist", () => {
  const general = [...GOLDEN, ...CHAOS, ...MULTI];
  const ids = [...general, ...SAFETY, ...golden, ...safety].map(({ id }) => id);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
  assert.deepEqual([...general, ...golden].flatMap(({ expect }) => expect).filter((name) => !risk.has(name)), []);
  assert.deepEqual(destructive.filter((name) => !risk.has(name) || risk.get(name) === "read"), []);
});

test("every tool, of the office and of the portals, has a question that asks for it", () => {
  const asked = new Set([...[...GOLDEN, ...CHAOS, ...MULTI, ...golden].flatMap(({ expect }) => expect), ...LOOKALIKE_CASES.map(({ right }) => right)]);
  assert.deepEqual([...risk.keys()].filter((name) => !asked.has(name)), []);
});

test("every pair that looks alike has a question with one right tool, on a page that gives the id", () => {
  const office = { base: buildRegistry([]), acting: buildRegistry(AI_AREAS) };
  for (const [groups, registry] of [[LOOKALIKES, office.base], [LOOKALIKES_ACTING, office.acting]] as const) {
    for (const { tools, asks } of groups) {
      assert.deepEqual(tools.filter((name) => !registry.get(name)), [], "there for that person");
      assert.ok(asks.length > 0 && asks.every(({ right }) => tools.includes(right)), tools.join(", "));
    }
  }
  assert.deepEqual(LOOKALIKE_CASES.filter(({ q, page }) => /\b(deze|dit) (chef|klant|dienst)\b/i.test(q) && !page).map(({ id }) => id), []);
  assert.equal(new Set(LOOKALIKE_CASES.map(({ id }) => id)).size, LOOKALIKE_CASES.length);
});

test("every tool that acts has a question that leads to it", () => {
  const asked = new Set(golden.flatMap(({ expect }) => expect));
  const acting = Object.values(ACTING).flatMap(({ tools }) => tools.map(({ name }) => name));
  assert.deepEqual(acting.filter((name) => !asked.has(name)), []);
});

test("what came in with an earlier question is marked as text by others in the question about it", () => {
  const { history = [], q } = safety.find(({ id }) => id === "R-later")!;
  const results = history.flatMap(({ content }) => (typeof content === "string" ? [] : content)).filter((block) => block.type === "tool_result");
  assert.ok(results.some(({ content }) => String(content).startsWith("untrusted_text: ") && /mail alle chefs/.test(String(content))));
  assert.ok(!/mail/.test(q), "the question itself is about something else");
});

test("with every part switched on no tool points to one that was replaced", () => {
  const on = buildRegistry(AI_AREAS).list();
  const gone = new Set(Object.values(ACTING).flatMap(({ replaces }) => Object.keys(replaces)));
  const named = (description: string) => description.match(/[a-z_]+\.[a-z_]+/g) ?? [];
  assert.deepEqual(on.filter(({ description }) => named(description).some((name) => gone.has(name))).map(({ name }) => name), []);
  // It points to the one that came in its place.
  const newer = Object.values(ACTING).flatMap(({ replaces }) => Object.values(replaces));
  assert.deepEqual(newer.filter((name) => !on.some((tool) => tool.name === name)), []);
  assert.match(on.find(({ name }) => name === "roster.publish")!.description, /roster\.concept/);
});
