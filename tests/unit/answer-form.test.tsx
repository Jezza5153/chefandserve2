/** The office form that says why nothing was saved. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { stubModule } from "../_support/preload";

// No browser here to press a button in: the form is called by hand, with its state in this file.
let state: [string | null, (form: FormData) => void, boolean];
stubModule("react", { ...React, useActionState: () => state, startTransition: (run: () => void) => run() });

type Submit = (e: { preventDefault: () => void; currentTarget: unknown }) => void;
async function form(answer: string | null, busy = false, send: (form: FormData) => void = () => {}) {
  const { AnswerForm } = await import("@/components/admin/AnswerForm");
  state = [answer, send, busy];
  return AnswerForm({ action: async () => null, children: <input name="startsAt" /> }) as React.ReactElement<{ onSubmit: Submit }>;
}

test("the sentence stands in the form, not while the next try is on its way", async () => {
  assert.match(renderToStaticMarkup(await form("Starttijd: vul een datum en een tijd in.")), /role="alert"[^>]*>Starttijd: vul/);
  assert.doesNotMatch(renderToStaticMarkup(await form("Starttijd: vul een datum en een tijd in.", true)), /alert/);
  assert.doesNotMatch(renderToStaticMarkup(await form(null)), /alert/);
});

test("sending keeps what is filled in, and a second press while it is busy sends nothing", async (t) => {
  // React empties a form it sends itself; not when the submit is taken over.
  t.mock.method(globalThis, "FormData", function (typed: unknown) {
    return { typed };
  });
  let kept = 0;
  const sent: unknown[] = [];
  const press = async (busy: boolean) =>
    (await form(null, busy, (typed) => sent.push(typed))).props.onSubmit({ preventDefault: () => kept++, currentTarget: "the form" });
  await press(false);
  await press(true);
  assert.equal(kept, 2);
  assert.deepEqual(sent, [{ typed: "the form" }]);
});
