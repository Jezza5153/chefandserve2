/** The forms that ask before a double: who it could be, the tick, and nothing lost of what was typed. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { AddAnswer } from "@/app/(admin)/admin/business/AddPersonForm";

import { stubModule } from "../_support/preload";

// No browser here to press a button in: the forms are called by hand, with their state in this file.
let state: [unknown, (typed: FormData) => void, boolean] = [null, () => {}, false];
let askedFor = "";
stubModule("react", {
  ...React,
  useActionState: () => state,
  useState: () => [askedFor, (next: string) => void (askedFor = next)],
  startTransition: (run: () => void) => run(),
});

type Submit = { onSubmit: (e: { preventDefault: () => void; currentTarget: unknown }) => void };
/** What is on the screen, without the script React adds to a form. */
const drawn = (form: React.ReactElement) => renderToStaticMarkup(form).replace(/<script[\s\S]*?<\/script>/g, "");
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const linde = { id: "k1", record: true, name: "Hotel Linde", why: "zelfde e-mailadres", href: "/admin/business/clients/k1" };
const login = { id: "u1", record: false, name: null, why: "Dit e-mailadres is al de login van een chef.", href: null };

async function addForm(answer: AddAnswer, more: { busy?: boolean; pick?: boolean; send?: (typed: FormData) => void } = {}) {
  const { AddPersonForm } = await import("@/app/(admin)/admin/business/AddPersonForm");
  state = [answer, more.send ?? (() => {}), more.busy ?? false];
  return AddPersonForm({
    action: async () => null,
    button: "Klant toevoegen",
    again: "Dit is een andere klant: toch toevoegen",
    pick: more.pick ? { label: "Kies deze voor de shift", href: "/admin/business/shifts/new?clientId=" } : undefined,
    children: <input name="companyName" />,
  }) as React.ReactElement<Submit>;
}

test("whoever it could be stands above the button, with an empty tick for exactly these ones", async () => {
  const html = drawn(await addForm({ error: "Kijk eerst wie het is.", same: [linde, login], mayDecide: true }));
  assert.match(plain(html), /^Kijk eerst wie het is\. Hotel Linde · zelfde e-mailadres Dit e-mailadres is al de login van een chef\. .*toch toevoegen .* Klant toevoegen$/);
  assert.match(html, /<a href="\/admin\/business\/clients\/k1" target="_blank"/);
  assert.deepEqual([...html.matchAll(/name="seen" value="(\w+)"/g)].map((m) => m[1]), ["k1", "u1"]);
  assert.match(html, /<input type="checkbox"[^>]* name="again"/);
  assert.doesNotMatch(html, /checked/);
  assert.doesNotMatch(html, /Kies deze/);
});

test("for a new shift the one we have can be chosen instead, and a login cannot", async () => {
  const html = drawn(await addForm({ error: "Kijk eerst.", same: [linde, login], mayDecide: true }, { pick: true }));
  assert.deepEqual([...html.matchAll(/href="([^"]*clientId=[^"]*)"/g)].map((m) => m[1]), ["/admin/business/shifts/new?clientId=k1"]);
});

test("without a name to judge there is no tick, and a typing mistake asks nothing", async () => {
  const hidden = drawn(await addForm({ error: "Vraag een collega.", same: [{ ...linde, name: null, href: null }], mayDecide: false }));
  assert.match(plain(hidden), /Onbekend voor jou · zelfde e-mailadres/);
  assert.doesNotMatch(hidden, /name="(again|seen)"|clients\/k1/);
  assert.doesNotMatch(drawn(await addForm({ error: "Naam: vul dit veld in." })), /name="again"|<ul/);
});

test("a second press while the first is on its way adds nobody, and what was typed stays", async (t) => {
  // React empties a form it sends itself; not when the submit is taken over.
  t.mock.method(globalThis, "FormData", function (typed: unknown) {
    return { typed };
  });
  let kept = 0;
  const sent: unknown[] = [];
  const event = { preventDefault: () => kept++, currentTarget: "the form" };
  for (const busy of [false, true]) (await addForm(null, { busy, send: (typed) => sent.push(typed) })).props.onSubmit(event);
  assert.equal(kept, 2);
  assert.deepEqual(sent, [{ typed: "the form" }]);
});

test("the question about a shared address brings a tick for the address that was sent, another refusal does not", async (t) => {
  const { SharedEmailForm } = await import("@/app/(admin)/admin/business/SharedEmailForm");
  const { SHARED_EMAIL_ASK, SHARED_EMAIL_FIELD } = await import("@/lib/domain/shared-email");
  const draw = (answer: string | null) => {
    state = [answer, () => {}, false];
    return SharedEmailForm({ action: async () => null, ask: SHARED_EMAIL_ASK, field: SHARED_EMAIL_FIELD, children: null }) as React.ReactElement<Submit>;
  };
  t.mock.method(globalThis, "FormData", function () {
    return { get: (name: string) => (name === "email" ? "info@test.invalid" : null) };
  });
  draw(null).props.onSubmit({ preventDefault: () => {}, currentTarget: "the form" });

  const asked = drawn(draw(`Er is niets opgeslagen: info@test.invalid staat ook bij Hotel Linde. ${SHARED_EMAIL_ASK}`));
  assert.match(asked, /<input type="checkbox"[^>]* name="sharedEmail" value="info@test\.invalid"/);
  assert.match(plain(asked), /Toch met dit e-mailadres$/);
  assert.doesNotMatch(asked, /checked/);
  assert.doesNotMatch(drawn(draw("Bedrijfsnaam: vul dit veld in.")), /checkbox/);
  assert.doesNotMatch(drawn(draw(null)), /checkbox|alert/);
});
