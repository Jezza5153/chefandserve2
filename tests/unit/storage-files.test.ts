/** Files in the storage: is it there, and where does an invoice go. */
import "../db/_storage";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { getR2, invoicePdfKey, objectExists } from "@/lib/r2";

/** The storage answers every question with this. Gives back what was asked. */
function storage(t: TestContext, answer: () => unknown) {
  const asked: { name: string; input: unknown }[] = [];
  t.mock.method(getR2()!.client, "send", async (command: { constructor: { name: string }; input: unknown }) => {
    asked.push({ name: command.constructor.name, input: command.input });
    return answer();
  });
  return asked;
}
const problem = (httpStatusCode?: number) => () => {
  throw Object.assign(new Error("storage"), { $metadata: { httpStatusCode } });
};

test("a file that arrived is there, one that did not is not", async (t) => {
  const asked = storage(t, () => ({}));
  assert.equal(await objectExists("chefs/a/b/id.pdf"), true);
  assert.deepEqual(asked, [{ name: "HeadObjectCommand", input: { Bucket: "test-bucket", Key: "chefs/a/b/id.pdf" } }]);
  storage(t, problem(404));
  assert.equal(await objectExists("chefs/a/b/id.pdf"), false);
});

test("a storage that refuses or does not answer is not the same as no file", async (t) => {
  for (const code of [403, 500, undefined]) {
    storage(t, problem(code));
    await assert.rejects(objectExists("x"), /storage/);
  }
});

test("the PDF of an invoice stands apart from the files of a chef or client", () => {
  assert.equal(invoicePdfKey("7f0c", "2026-0042"), "invoices/7f0c/2026-0042.pdf");
  assert.equal(invoicePdfKey("7f0c", "../2026/0042"), "invoices/7f0c/_2026_0042.pdf");
});
