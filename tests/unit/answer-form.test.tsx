/** The form that says why nothing was saved, and its button. */
import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";

import { redirect } from "next/navigation";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";

import { stubModule } from "../_support/preload";

// No browser here to press a button in: the form is called by hand, with its state in this file.
const now: { answer: string | null; busy: boolean; work: Promise<unknown> } = { answer: null, busy: false, work: Promise.resolve() };
stubModule("react", {
  ...React,
  useActionState: () => [null, () => {}, false],
  useState: () => [now.answer, (said: string | null) => void (now.answer = said)],
  useTransition: () => [now.busy, (run: () => unknown) => void (now.work = Promise.resolve(run()))],
});
/** A form that React sends itself, by its server action. */
const plain = { pending: false };
stubModule("react-dom", { ...ReactDOM, useFormStatus: () => plain });
beforeEach(() => void Object.assign(now, { answer: null, busy: false, work: Promise.resolve() }));

type Action = (previous: string | null, typed: unknown) => Promise<string | null>;
async function form(action: Action = async () => null) {
  const { AnswerForm } = await import("@/components/forms/AnswerForm");
  const { SubmitButton } = await import("@/components/forms/SubmitButton");
  return AnswerForm({
    action: action as never,
    children: <SubmitButton className="rood">Opslaan</SubmitButton>,
  }) as React.ReactElement<{ onSubmit: (e: unknown) => void }>;
}
const html = async () => renderToStaticMarkup(await form());

/** Press the button. The answer is the number of times the browser was kept from emptying the form. */
async function press(t: TestContext, action: Action): Promise<number> {
  t.mock.method(globalThis, "FormData", function (typed: unknown) {
    return { typed };
  });
  let kept = 0;
  (await form(action)).props.onSubmit({ preventDefault: () => kept++, currentTarget: "the form" });
  t.mock.restoreAll();
  return kept;
}
/** Where the form stands in the browser. */
function at(t: TestContext, pathname: string, cookie = "") {
  Object.assign(globalThis, { location: { pathname }, document: { cookie } });
  t.after(() => {
    for (const name of ["location", "document"]) delete (globalThis as Record<string, unknown>)[name];
  });
}

test("the sentence stands in the form, not while the next try is on its way", async () => {
  now.answer = "Starttijd: vul een datum en een tijd in.";
  assert.match(await html(), /role="alert"[^>]*>Starttijd: vul/);
  now.busy = true;
  assert.doesNotMatch(await html(), /alert/);
  Object.assign(now, { answer: null, busy: false });
  assert.doesNotMatch(await html(), /alert/);
});

test("sending keeps what is filled in, and a second press while it is busy sends nothing", async (t) => {
  // React empties a form it sends itself; not when the submit is taken over.
  const sent: unknown[] = [];
  const send: Action = async (_, typed) => (sent.push(typed), "Kies een rol.");
  assert.equal(await press(t, send), 1);
  await now.work;
  assert.equal(now.answer, "Kies een rol.");
  now.busy = true;
  assert.equal(await press(t, send), 1);
  assert.deepEqual(sent, [{ typed: "the form" }]);
});

test("the button is off and says so while the form is on its way", async () => {
  assert.match(await html(), /<button type="submit" class="[^"]*rood"[^>]*>Opslaan</);
  assert.doesNotMatch(await html(), /disabled=""/);
  now.busy = true;
  assert.match(await html(), /<button type="submit" disabled=""[^>]*>Even geduld…</);
});

test("in a form without an answer of its own the button does the same, also in another language", async (t) => {
  const { SubmitButton } = await import("@/components/forms/SubmitButton");
  const button = () => renderToStaticMarkup(<form><SubmitButton busyText="One moment…">Save</SubmitButton></form>);
  assert.match(button(), /<button type="submit"[^>]*>Save</);
  plain.pending = true;
  t.after(() => void (plain.pending = false));
  assert.match(button(), /<button type="submit" disabled=""[^>]*>One moment…</);
});

test("when the connection drops, the form stays and says what to do", async (t) => {
  const lost: Action = () => Promise.reject(new TypeError("Failed to fetch"));
  at(t, "/client/request");
  await press(t, lost);
  await now.work;
  assert.match(now.answer ?? "", /geen antwoord.*staat er nog.*probeer het dan opnieuw/);
  assert.doesNotMatch(now.answer ?? "", /fetch/);

  // The chef portal has a second language, the other pages do not.
  at(t, "/chef/profile", "a=1; cs_locale=en");
  await press(t, lost);
  await now.work;
  assert.match(now.answer ?? "", /no answer.*still here/);
  at(t, "/client/request", "a=1; cs_locale=en");
  await press(t, lost);
  await now.work;
  assert.match(now.answer ?? "", /geen antwoord/);
});

test("a form that was saved goes on to the next page", async (t) => {
  at(t, "/client/request");
  await press(t, async () => redirect("/client/request?ok=1"));
  await assert.rejects(now.work, (e: { digest?: string }) => e.digest!.includes("/client/request?ok=1"));
  assert.equal(now.answer, null);
});
