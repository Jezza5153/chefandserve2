/**
 * Does the assistant say the right thing? A real model answers the questions of
 * ./lib/ai-eval-cases.ts, for the office and for the portals, with made-up results of the tools:
 * nothing is looked up, written or sent. Checked are the facts and the rules, what it wanted to do,
 * and plain words. Whether an answer is kind is for a person: the wrong ones are printed in full.
 *
 *   npx tsx --env-file=.env.local scripts/eval-ai-answers.mts [id ...]
 *
 * Runs on the supplier of AI_PROVIDER, one to three calls per question. Ends with 1 when an answer is
 * wrong, and with 78 when there was nothing to test with (no key, no credit, an outage).
 */
import "./lib/test-db.mjs";

const { evalAndExit, play } = await import("./lib/ai-eval");
const { ANSWER_CASES, judge } = await import("./lib/ai-eval-cases");

const KIND = { missing: "ontbreekt", forbidden: "mag niet", action: "actie", jargon: "geen gewone taal", length: "te lang" };

await evalAndExit(
  "Goede antwoorden",
  ANSWER_CASES.map((c) => ({
    id: c.id,
    question: c.question,
    run: async (brain) => {
      const outcome = await play(brain, c);
      const problems = judge(c, outcome).map(({ kind, text }) => `${KIND[kind]}: ${text}`);
      return problems.length > 0 ? [...problems, `antwoord: ${outcome.said || "geen"}`] : [];
    },
  })),
);
