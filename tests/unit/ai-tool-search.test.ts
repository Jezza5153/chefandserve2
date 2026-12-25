/** Claude looks up the tools it seldom needs, when AI_TOOL_SEARCH_ENABLED is on. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { Audience } from "@/lib/ai/config";
import { frozenFor, registryFor } from "@/lib/ai/runtime/system-prompt";
import { ALWAYS_THERE, fromClaudeName, TOOL_SEARCH } from "@/lib/ai/runtime/tool-definitions";
import { AI_AREAS, env } from "@/lib/env";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { AREA_CASES } from "../../scripts/lib/ai-cases";
import { CHAOS, GOLDEN, MULTI } from "../../scripts/lib/ai-cases/general";
import { LOOKALIKE_CASES } from "../../scripts/lib/ai-cases/lookalikes";

const rights = new Set(ROLE_GRANTS.planner);
const settings = (t: TestContext, values: Partial<typeof env>) => {
  const before = { ...env };
  Object.assign(env, values);
  t.after(() => void Object.assign(env, { AI_PROVIDER: undefined, AI_TOOL_SEARCH_ENABLED: undefined, AI_ACTS: undefined }, before));
};
const sent = (who: Audience) => frozenFor(who, registryFor(who, rights));
const text = (who: Audience) => sent(who).system.map((block) => block.text).join("\n");

test("only Claude searches, only for the office, and only with the switch on", (t) => {
  settings(t, { AI_TOOL_SEARCH_ENABLED: undefined, AI_PROVIDER: "anthropic" });
  const plain = Object.fromEntries((["owner", "planner", "chef", "client"] as const).map((who) => [who, JSON.stringify(sent(who))])) as Record<Audience, string>;
  assert.doesNotMatch(plain.owner, /defer_loading|tool_search|Meer opzoekers/);

  Object.assign(env, { AI_TOOL_SEARCH_ENABLED: "true" });
  for (const who of ["owner", "planner"] as const) assert.notEqual(JSON.stringify(sent(who)), plain[who], who);
  for (const who of ["chef", "client"] as const) assert.equal(JSON.stringify(sent(who)), plain[who], who);

  for (const AI_PROVIDER of ["openai", "fake"]) {
    Object.assign(env, { AI_PROVIDER });
    for (const who of ["owner", "planner"] as const) assert.equal(JSON.stringify(sent(who)), plain[who], `${AI_PROVIDER}: ${who}`);
  }
});

test("the lookups that most questions start with are there, and every tool that does something", (t) => {
  settings(t, { AI_TOOL_SEARCH_ENABLED: "true", AI_PROVIDER: "anthropic", AI_ACTS: AI_AREAS.join(",") });
  for (const who of ["owner", "planner"] as const) {
    const registry = registryFor(who, rights);
    const [search, ...tools] = sent(who).tools;
    assert.deepEqual(search, TOOL_SEARCH);
    const hidden = new Set(tools.flatMap((tool) => ("defer_loading" in tool ? [fromClaudeName(tool.name)] : [])));
    assert.equal(tools.length, registry.list().length, "Claude finds only what is sent along");
    assert.deepEqual(registry.list().filter(({ name, risk }) => hidden.has(name) !== (risk === "read" && !ALWAYS_THERE.has(name))), []);
    assert.ok(hidden.size > 20, `${who}: ${hidden.size}`);
    assert.ok(tools.every((tool) => !("defer_loading" in tool && "strict" in tool)));
  }
  assert.deepEqual([...ALWAYS_THERE].filter((name) => registryFor("owner", rights).get(name)?.risk !== "read"), []);
});

/* ----- can it be found? --------------------------------------------------------- */

const wordsOf = (of: string): string[] => of.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").match(/[a-z0-9]+/g) ?? [];

/** The usual ranking by words (BM25), as far as its papers tell. Claude's own search can weigh it a little differently. */
function finder(who: Audience) {
  const tools = sent(who).tools.flatMap((tool) => ("defer_loading" in tool ? [tool] : []));
  const pages = tools.map((tool) => {
    const fields = Object.entries((tool.input_schema.properties ?? {}) as Record<string, { description?: string }>);
    return { name: fromClaudeName(tool.name), words: wordsOf([tool.name, tool.description, ...fields.flatMap(([name, { description }]) => [name, description])].join(" ")) };
  });
  const average = pages.reduce((sum, { words }) => sum + words.length, 0) / pages.length;
  return (question: string): string[] =>
    pages
      .map(({ name, words }) => {
        const score = [...new Set(wordsOf(question))].reduce((sum, word) => {
          const times = words.filter((one) => one === word).length;
          const holding = pages.filter((page) => page.words.includes(word)).length;
          const rare = Math.log(1 + (pages.length - holding + 0.5) / (holding + 0.5));
          return sum + (rare * times * 2.2) / (times + 1.2 * (0.25 + (0.75 * words.length) / average));
        }, 0);
        return { name, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(({ name }) => name);
}

test("Claude hears what else there is, and those words lead to the right tool", (t) => {
  settings(t, { AI_TOOL_SEARCH_ENABLED: "true", AI_PROVIDER: "anthropic" });
  for (const who of ["owner", "planner"] as const) {
    const find = finder(who);
    const lost: string[] = [];
    for (const tool of sent(who).tools) {
      if (!("defer_loading" in tool)) continue;
      const { name, title } = registryFor(who, rights).get(fromClaudeName(tool.name))!;
      assert.ok(text(who).includes(title), `${who} does not hear of ${name}`);
      if (!find(title).includes(name)) lost.push(`${name}: "${title}" gives ${find(title).join(", ")}`);
    }
    assert.deepEqual(lost, [], who);
  }
});

test("a question of the office shares words with the hidden tool it needs", (t) => {
  settings(t, { AI_TOOL_SEARCH_ENABLED: "true", AI_PROVIDER: "anthropic" });
  const find = finder("owner");
  const hidden = new Set(sent("owner").tools.flatMap((tool) => ("defer_loading" in tool ? [fromClaudeName(tool.name)] : [])));
  const asked = [
    ...[...GOLDEN, ...CHAOS, ...MULTI, ...AREA_CASES.golden].map(({ id, who, q, expect }) => ({ id, who, q, right: expect })),
    ...LOOKALIKE_CASES.map(({ id, who, q, right }) => ({ id, who, q, right: [right] })),
  ].filter(({ who, right }) => (who ?? "owner") === "owner" && right.every((name) => hidden.has(name)));
  const lost = asked.filter(({ q, right }) => !find(q).some((name) => right.includes(name)));
  // Claude picks its own words to search with, so a few of these are no mistake. Many are.
  t.diagnostic(`${asked.length - lost.length} of ${asked.length} found; not: ${lost.map(({ id, right }) => `${id} (${right.join(", ")})`).join(", ")}`);
  assert.ok(asked.length > 40 && lost.length <= asked.length * 0.15, lost.map(({ id }) => id).join(", "));
});
