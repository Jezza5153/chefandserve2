/** Several things on one yes: what is skipped, what stops the rest, and how the outcome reads. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { linesInWords, runLines } from "@/lib/ai/runtime/lines";

const step = (id: string) => ({ kind: "proef", data: { id }, label: id });

test("a refusal with a reason is skipped, and the others go on", async () => {
  const { lines, undo, ids } = await runLines(["a", "b", "c"], async (id) =>
    id === "b" ? { ok: false, why: "geen tarief" } : { ok: true, undo: [step(id)], ids: [id] },
  );
  assert.deepEqual(lines, [{ ended: "done" }, { ended: "skipped", why: "geen tarief" }, { ended: "done" }]);
  assert.deepEqual([undo.map(({ label }) => label), ids], [["a", "c"], ["a", "c"]]);
});

test("a fault nobody can explain stops the rest", async (t) => {
  t.mock.method(console, "error", () => {});
  const tried: string[] = [];
  const { lines, ids } = await runLines(["a", "b", "c", "d"], async (id) => {
    tried.push(id);
    if (id === "b") throw new Error("connection lost");
    return { ok: true, ids: [id] };
  });
  assert.deepEqual(lines.map(({ ended }) => ended), ["done", "unsure", "not_tried", "not_tried"]);
  assert.deepEqual([tried, ids], [["a", "b"], ["a"]]);
  assert.ok(!JSON.stringify(lines).includes("connection"));
});

test("when the time is up the one that hangs is not certain, and nothing new begins", async (t) => {
  t.mock.method(console, "error", () => {});
  const tried: string[] = [];
  const { lines } = await runLines(
    ["a", "b", "c"],
    async (id) => {
      tried.push(id);
      if (id === "b") await new Promise((resolve) => setTimeout(resolve, 2_000).unref());
      return { ok: true };
    },
    100,
  );
  assert.deepEqual(lines.map(({ ended }) => ended), ["done", "unsure", "not_tried"]);
  assert.deepEqual(tried, ["a", "b"]);
});

test("the outcome names what was done, what was skipped and why, and what was not tried", () => {
  const labels = ["Jo", "Kim", "Lou", "Max", "Noa"];
  assert.equal(
    linesInWords(labels, [{ ended: "done" }, { ended: "skipped", why: "geen tarief." }, { ended: "done" }, { ended: "unsure" }, { ended: "not_tried" }]),
    "2 van 5 gedaan: Jo; Lou. Overgeslagen: Kim (geen tarief). Niet zeker: Max. Controleer dat eerst. Niet geprobeerd: Noa.",
  );
  assert.equal(linesInWords(["Jo"], [{ ended: "done" }]), "1 van 1 gedaan: Jo.");
  assert.equal(linesInWords(["Jo"], [{ ended: "skipped", why: "al gedaan" }]), "0 van 1 gedaan. Overgeslagen: Jo (al gedaan).");
});
