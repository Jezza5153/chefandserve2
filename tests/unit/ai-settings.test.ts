/** Settings of the assistant at the start of the app. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

const load = createRequire(__filename);
const file = join(process.cwd(), "src/lib/env.ts");

/** Start the app with these settings. */
function start(settings: Record<string, string>) {
  Object.assign(process.env, settings);
  delete load.cache[file];
  try {
    load(file);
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
