/** Settings of the assistant at the start of the app. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { cvProfilingEnabled, memoryMiningEnabled, preplanEnabled, watchdogEnabled } from "@/lib/ai/config";

const load = createRequire(__filename);
const file = join(process.cwd(), "src/lib/env.ts");

/** Start the app with these settings: what the code reads. */
function start(settings: Record<string, string>) {
  Object.assign(process.env, settings);
  delete load.cache[file];
  try {
    return (load(file) as typeof import("@/lib/env")).env;
  } finally {
    for (const name of Object.keys(settings)) delete process.env[name];
  }
}

test("a wrong model, supplier or budget does not stop the site", () => {
  start({
    AI_ENABLED: "true",
    AI_AUDIENCE: "everybody",
    AI_PROVIDER: "gemini",
    AI_MODEL_OWNER: "claude-99",
    AI_DAILY_BUDGET_USD: "veel",
    AI_DAILY_BUDGET: "",
    OPENAI_MODEL: "gpt-99",
  });
});

test("a Claude key in the field for OpenAI is named at the start", () => {
  assert.throws(() => start({ OPENAI_API_KEY: "sk-ant-test" }), /ANTHROPIC_API_KEY/);
  start({ ANTHROPIC_API_KEY: "sk-ant-test" });
});

test("where the assistant may act: nowhere until somebody names an area, and only in areas that exist", () => {
  assert.equal(start({}).AI_ACTS, undefined);
  assert.equal(start({ AI_ACTS: "" }).AI_ACTS, "");
  assert.equal(start({ AI_ACTS: "office" }).AI_ACTS, "office");
  assert.equal(start({ AI_ACTS: "planning, hours,money,chefs , clients,office," }).AI_ACTS, "planning, hours,money,chefs , clients,office,");
  for (const [list, word] of [["office,plannning", "plannning"], ["alles", "alles"], ["true", "true"], ["Money", "Money"], ["planning;hours", "planning;hours"]] as const) {
    assert.throws(
      () => start({ AI_ACTS: list }),
      (e: Error) => e.message.includes(`AI_ACTS: "${word}" is not an area. Choose from planning, hours, money, chefs, clients, office`),
      list,
    );
  }
  // Every wrong word at once, so nobody has to start again for the next one.
  assert.throws(() => start({ AI_ACTS: "een,office,twee" }), /"een"[\s\S]*"twee"/);
});

test("a job at night runs only when its setting says true", () => {
  const jobs = {
    AI_MEMORY_MINING_ENABLED: memoryMiningEnabled,
    AI_PREPLAN_ENABLED: preplanEnabled,
    AI_WATCHDOG_ENABLED: watchdogEnabled,
    CV_AI_PROFILING_ENABLED: cvProfilingEnabled,
  };
  for (const [name, on] of Object.entries(jobs)) {
    assert.equal(on(), false, `${name} not set`);
    for (const [value, expected] of [["false", false], ["", false], ["1", false], ["true", true]] as const) {
      process.env[name] = value;
      assert.equal(on(), expected, `${name}=${value}`);
    }
    delete process.env[name];
  }
});
