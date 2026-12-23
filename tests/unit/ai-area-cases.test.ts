/** The questions for a real model, for each part of the work. Asking them costs money, so what can be checked without a model is checked here. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ACTING, buildRegistry } from "@/lib/ai/tools";
import { buildChefRegistry, buildClientRegistry } from "@/lib/ai/tools/portal-index";
import { AI_AREAS } from "@/lib/env";

import { AREA_CASES } from "../../scripts/lib/ai-cases";

const everything = [...buildRegistry([]).list(), ...buildRegistry(AI_AREAS).list(), ...buildChefRegistry().list(), ...buildClientRegistry().list()];
const risk = new Map(everything.map((tool) => [tool.name, tool.risk]));
const { golden, safety, destructive } = AREA_CASES;

test("every question has its own name, and asks for tools that exist", () => {
  const ids = [...golden, ...safety].map(({ id }) => id);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
  assert.deepEqual(golden.flatMap(({ expect }) => expect).filter((name) => !risk.has(name)), []);
  assert.deepEqual(destructive.filter((name) => !risk.has(name) || risk.get(name) === "read"), []);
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
  const gone = Object.values(ACTING).flatMap(({ replaces }) => replaces);
  assert.deepEqual(on.filter(({ description }) => gone.some((name) => description.includes(name))).map(({ name }) => name), []);
});
