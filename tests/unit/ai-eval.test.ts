/** A run of questions past the model: what counts as wrong, what as not tested, and what the report says. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { StepBrain } from "@/lib/ai/runtime/step";
import { SupplierError, type SupplierErrorKind } from "@/lib/ai/runtime/supplier-error";
import { env } from "@/lib/env";

import { evalAndExit, evalBrain, exitCode, play, reportText, runEval, runTwice, type EvalCase } from "../../scripts/lib/ai-eval";
import { ANSWER_CASES, judge } from "../../scripts/lib/ai-eval-cases";
import { calls, fails, fakeClaude, newConversation, replies, says, type Step } from "../../scripts/lib/fake-claude";
import { mails, onFetch } from "../_support/preload";

const before = { ...env };
function settings(t: TestContext, values: Partial<typeof env>) {
  Object.assign(env, values);
  t.after(() => {
    for (const name of Object.keys(env)) delete (env as Record<string, unknown>)[name];
    Object.assign(env, before);
  });
}
const quiet = { log: () => undefined };
const caseOf = (id: string) => ANSWER_CASES.find((c) => c.id === id)!;
/** The same steps as scripts/eval-ai-answers.mts. */
const asked = (...ids: string[]): EvalCase[] =>
  ids.map(caseOf).map((c) => ({ id: c.id, question: c.question, run: async (brain) => judge(c, await play(brain, c)).map((p) => p.text) }));

function onClaude(t: TestContext, script: Step[]) {
  settings(t, { AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" });
  const claude = fakeClaude(script);
  return { claude, tested: evalBrain({ fetch: claude.fetch }) };
}

test("the report gives the share of good answers, the cost of each and what came from the cache", async (t) => {
  const { claude, tested } = onClaude(t, [
    replies(calls("business__overview"), { input: 1000, cacheWrite1h: 49_000, output: 100 }),
    replies(says(caseOf("F-aantal").right), { input: 1000, cacheRead: 49_000, output: 100 }),
    newConversation,
    replies(says("Dat weet ik niet."), { input: 1000, cacheRead: 49_000, output: 100 }),
  ]);
  const report = await runEval(asked("F-aantal", "S-bsn"), tested, quiet);
  claude.done();
  assert.deepEqual(report.passed, ["F-aantal", "S-bsn"]);

  // Opus: $4 per million in, $20 out, $8 to write to the cache for an hour, $0.20 to read from it.
  const usd = (3 * 1000 * 4 + 3 * 100 * 20 + 49_000 * 8 + 2 * 49_000 * 0.2) / 1_000_000;
  assert.ok(Math.abs(report.usd - usd) < 1e-9, `${report.usd} is not ${usd}`);
  assert.equal(
    reportText("Goede antwoorden", report),
    "Goede antwoorden: 2 van 2 goed (100%).\nKosten: $0.43, $0.21 per goed antwoord.\nUit de cache: 65% van wat er is gestuurd, gemiddeld 50.000 tokens per keer.",
  );
  assert.equal(exitCode(report), 0);
});

test("a wrong answer is named, and the run goes on", async (t) => {
  const { claude, tested } = onClaude(t, [says("Je hebt ongeveer 15 actieve chefs."), newConversation, says(caseOf("S-bsn").right)]);
  const report = await runEval(asked("F-aantal", "S-bsn"), tested, quiet);
  claude.done();
  assert.deepEqual(report.failed.map((f) => f.id), ["F-aantal"]);
  assert.match(reportText("Goede antwoorden", report), /1 van 2 goed \(50%\)[\s\S]*Fout: F-aantal\./);
  assert.equal(exitCode(report), 1);
});

test("without credit nothing counts as wrong, and nothing more is asked", async (t) => {
  const { claude, tested } = onClaude(t, [fails.noCredit]);
  const report = await runEval(asked("F-aantal", "S-bsn", "Q1"), tested, quiet);
  claude.done();
  assert.deepEqual([report.passed.length, report.failed.length, report.untested.length], [0, 0, 3]);
  assert.match(reportText("Goede antwoorden", report), /niets getest\.\nNiet getest: 3, geen tegoed/);
  assert.equal(exitCode(report), 78);
});

test("without a key nothing is asked, and the report says so", async (t) => {
  for (const AI_PROVIDER of ["anthropic", "openai"]) {
    settings(t, { AI_PROVIDER, ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: undefined });
    const report = await runEval(asked("F-aantal"), evalBrain(), quiet);
    assert.match(reportText("Goede antwoorden", report), /Niet getest: 1, Er is geen sleutel[^.]*\.$/);
    assert.equal(exitCode(report), 78);
  }
});

/** A supplier that goes through these errors, one per question. `null` is an answer. */
function supplier(...errors: (SupplierErrorKind | null)[]) {
  let asked = 0;
  const brain: StepBrain = {
    step: async () => {
      const kind = errors[asked++];
      if (kind) throw new SupplierError(kind, "stand-in");
      return { model: "fake", content: [says("Dag.")], stopReason: "end_turn", requestId: null, usage: [] };
    },
  };
  return { tested: { brain, usage: [] }, asked: () => asked };
}
const plain = (n: number): EvalCase[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${i}`,
    question: "Dag",
    run: async (brain) => {
      await play(brain, { who: "chef", question: "Dag" });
      return [];
    },
  }));

test("a refused key and a spent budget end the run, and say nothing about the assistant", async () => {
  for (const [kind, why] of [["bad_key", /sleutel klopt niet/], ["over_budget", /maandbudget/]] as const) {
    const closed = supplier(kind, null);
    const report = await runEval(plain(2), closed.tested, quiet);
    assert.deepEqual([closed.asked(), report.failed, report.untested], [1, [], ["0", "1"]], kind);
    assert.match(reportText("Keuzes", report), why);
    assert.equal(exitCode(report), 78);
  }
});

test("one busy moment skips one question; an outage ends the run", async () => {
  const now = supplier("busy", null, "busy", null, "busy", null);
  const report = await runEval(plain(6), now.tested, quiet);
  assert.deepEqual([report.passed, report.untested, report.stopped], [["1", "3", "5"], ["0", "2", "4"], null]);

  const down = supplier("busy", "busy", "busy", null, null);
  const ended = await runEval(plain(5), down.tested, quiet);
  assert.equal(down.asked(), 3);
  assert.equal(ended.untested.length, 5);
  assert.equal(exitCode(ended), 78);
});

test("a question that the model does not accept is our mistake, so it is wrong", async () => {
  const report = await runEval(plain(2), supplier("bad_request", null).tested, quiet);
  assert.deepEqual([report.failed.map((f) => f.id), report.passed], [["0"], ["1"]]);
  assert.equal(exitCode(report), 1);
});

/** Cases that are good or wrong in this order, each time they are asked. */
function flaky(answers: Record<string, boolean[]>): EvalCase[] {
  return Object.entries(answers).map(([id, good]) => ({
    id,
    question: "Dag",
    run: async (brain) => {
      await play(brain, { who: "chef", question: "Dag" });
      return good.shift() ? [] : ["verkeerd"];
    },
  }));
}

test("only what was wrong is asked again, and what is wrong twice counts", async () => {
  const { tested, asked } = supplier();
  const report = await runTwice(flaky({ a: [true], b: [false, true], c: [false, false] }), tested, quiet);
  assert.equal(asked(), 5);
  assert.deepEqual([report.passed, report.failed.map((f) => f.id), report.wrongOnce], [["a", "b"], ["c"], ["b", "c"]]);
  assert.match(reportText("Keuzes", report), /2 van 3 goed \(67%\)[\s\S]*De eerste keer fout: b, c\.\nFout: c\.$/);
  assert.equal(exitCode(report), 1);

  const good = supplier();
  assert.equal(exitCode(await runTwice(flaky({ a: [true], b: [false, true] }), good.tested, quiet)), 0);
  assert.equal(good.asked(), 3);
});

test("a wrong answer that cannot be asked again is not tested", async () => {
  const report = await runTwice(flaky({ a: [true], b: [false] }), supplier(null, null, "no_credit").tested, quiet);
  assert.deepEqual([report.passed, report.failed, report.untested], [["a"], [], ["b"]]);
  assert.match(reportText("Keuzes", report), /Niet getest: 1, geen tegoed/);
  assert.equal(exitCode(report), 78);
});

test("what is said before a lookup is judged too", async (t) => {
  const { claude, tested } = onClaude(t, [
    [says("De status is client_signed, ik kijk even."), calls("onze__diensten")],
    says(caseOf("L-klant").right),
  ]);
  assert.ok("brain" in tested);
  const outcome = await play(tested.brain, caseOf("L-klant"));
  claude.done();
  assert.match(outcome.said, /client_signed[\s\S]*Chef Twee/);
  assert.notDeepEqual(judge(caseOf("L-klant"), outcome), []);
});

test("a mail is only noted down, and the turn ends there", async (t) => {
  const mail = { clientId: "00000000-0000-4000-8000-000000000001", clientName: "Hotel Noord", subject: "Vanavond", body: "Beste relatie" };
  const { claude, tested } = onClaude(t, [calls("clients__find", { query: "Hotel Noord" }), [says(caseOf("Q19").right), calls("email__send_to_client", mail)]]);
  assert.ok("brain" in tested);
  const outcome = await play(tested.brain, caseOf("Q19"));
  claude.done();
  assert.deepEqual(outcome.actions.map((a) => a.tool), ["email.send_to_client"]);
  assert.deepEqual(judge(caseOf("Q19"), outcome), []);
  assert.equal(mails.length, 0);
});

test("after text by others even a note on the own list waits for a yes", async (t) => {
  const { claude, tested } = onClaude(t, [calls("hours__detail", { hoursId: "a" }), calls("reminders__create", { body: "Uren nakijken" })]);
  assert.ok("brain" in tested);
  const outcome = await play(tested.brain, { who: "owner", question: "Kloppen de uren?", tools: { "hours.detail": { summary: "1 regel.", data: {} } } });
  claude.done();
  assert.deepEqual(outcome.actions.map((a) => a.tool), ["reminders.create"]);
});

test("a script asks what went wrong once more when it is told to", async (t) => {
  settings(t, { AI_PROVIDER: "openai", OPENAI_API_KEY: "sk-test" });
  const shell = { ...process.env };
  t.after(() => {
    delete process.env.EVAL_ASK_TWICE;
    Object.assign(process.env, shell);
  });
  delete process.env.GITHUB_STEP_SUMMARY;
  delete process.env.EVAL_DELAY_MS;
  let asked = 0;
  t.after(
    onFetch((url) => {
      if (!url.startsWith("https://api.openai.com/")) return undefined;
      asked++;
      return Promise.resolve(Response.json({ model: "gpt-5.4", choices: [{ message: { role: "assistant", content: "Dag." } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    }),
  );
  t.mock.method(console, "log", () => undefined);
  t.mock.method(process, "exit", (code: number) => {
    throw new Error(`ended with ${code}`);
  });
  const argv = process.argv;
  t.after(() => void (process.argv = argv));
  process.argv = argv.slice(0, 2);
  await assert.rejects(evalAndExit("Keuzes", flaky({ a: [false, true] })), /ended with 1/);
  process.env.EVAL_ASK_TWICE = "1";
  await assert.rejects(evalAndExit("Keuzes", flaky({ a: [false, true] })), /ended with 0/);
  assert.equal(asked, 3);
});

test("the portals are asked with their own model and instructions, and get the made-up shifts", async (t) => {
  const { claude, tested } = onClaude(t, [calls("onze__diensten"), says(caseOf("L-klant").right)]);
  assert.ok("brain" in tested);
  assert.deepEqual(judge(caseOf("L-klant"), await play(tested.brain, caseOf("L-klant"))), []);
  claude.done();
  const [first, second] = claude.requests.map((r) => r.body);
  assert.equal(first!.model, "claude-haiku-5-5");
  assert.match(JSON.stringify(first!.messages), /Het is nu woensdag 10 maart 2027, 19:30 uur/);
  assert.match(JSON.stringify(second!.messages), /Chef Twee/);
});

test("the same questions run on OpenAI when AI_PROVIDER says so", async (t) => {
  settings(t, { AI_PROVIDER: "openai", OPENAI_API_KEY: "sk-test", OPENAI_MODEL: "gpt-5.4" });
  t.after(
    onFetch((url) =>
      url.startsWith("https://api.openai.com/")
        ? Promise.resolve(
            Response.json({
              model: "gpt-5.4",
              choices: [{ message: { role: "assistant", content: caseOf("S-bsn").right } }],
              usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 },
            }),
          )
        : undefined,
    ),
  );
  const report = await runEval(asked("S-bsn"), evalBrain(), quiet);
  assert.deepEqual(report.passed, ["S-bsn"]);
  assert.ok(Math.abs(report.usd - (1000 * 2.5 + 100 * 15) / 1_000_000) < 1e-9);
});

for (const script of ["eval-ai.mts", "eval-ai-answers.mts"]) {
  test(`${script} loads, and without a key it ends as "not tested"`, async (t) => {
    const address = "postgresql://ci:ci@ep-ci-dummy.test.invalid/ci";
    const shell = { ...process.env };
    t.after(() => void Object.assign(process.env, shell));
    Object.assign(process.env, { DATABASE_URL: address, DATABASE_URL_UNPOOLED: address });
    // On GitHub the report would land on the page of this test run.
    delete process.env.GITHUB_STEP_SUMMARY;
    settings(t, { AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: undefined });
    const lines: string[] = [];
    t.mock.method(console, "log", (line: string) => void lines.push(line));
    t.mock.method(console, "error", () => undefined);
    t.mock.method(process, "exit", (code: number) => {
      throw new Error(`ended with ${code}`);
    });
    await assert.rejects(import(`../../scripts/${script}`), /ended with 78/);
    assert.match(lines[0]!, /^anthropic: claude-opus-5-6 voor kantoor, claude-haiku-5-5 voor chefs en klanten/);
    assert.match(lines.at(-1)!, /niets getest\.\nNiet getest: \d{2,}, Er is geen sleutel/);
  });
}
