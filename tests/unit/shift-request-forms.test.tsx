/** The forms with which a client asks to change or cancel a shift. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { stubModule } from "../_support/preload";

type Form = typeof import("@/app/(client)/client/shifts/[shiftId]/CancelRequestModal").CancelRequestModal;
type Props = { onClick?: () => void; children?: React.ReactNode };

// No browser here to click in: the form is called by hand, with its one state kept in this file.
let open = false;
let focused = 0;
stubModule("react", {
  ...React,
  useState: () => [open, (v: unknown) => (open = typeof v === "function" ? v(open) : v)],
  useRef: () => ({ current: { focus: () => focused++ } }),
});

const screen = (Form: Form) => Form({ action: () => {}, hasOpenRequest: false });
const html = (Form: Form) => renderToStaticMarkup(screen(Form));

function click(node: React.ReactNode, text: string): boolean {
  if (Array.isArray(node)) return node.some((child) => click(child, text));
  if (!React.isValidElement<Props>(node)) return false;
  if (node.type === "button" && node.props.children === text) {
    node.props.onClick!();
    return true;
  }
  return click(node.props.children, text);
}

const forms = [
  {
    load: async (): Promise<Form> =>
      (await import("@/app/(client)/client/shifts/[shiftId]/CancelRequestModal")).CancelRequestModal,
    opener: "Annulering aanvragen",
    back: "Terug, niet annuleren",
    send: "Annuleringsverzoek versturen",
  },
  {
    load: async (): Promise<Form> =>
      (await import("@/app/(client)/client/shifts/[shiftId]/ChangeRequestModal")).ChangeRequestModal,
    opener: "Wijziging aanvragen",
    back: "Terug, niets wijzigen",
    send: "Verzoek versturen",
  },
];

for (const { load, opener, back, send } of forms) {
  test(`"${back}" is the way out, and it sends nothing`, async () => {
    const buttons = [...html(await load()).matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map((m) => ({
      attributes: m[1]!,
      text: m[2]!.trim(),
    }));
    const out = buttons.find((b) => b.text === back);
    assert.ok(out, `buttons: ${buttons.map((b) => b.text).join(", ")}`);
    assert.match(out.attributes, /type="button"/);
    assert.deepEqual(
      buttons.filter((b) => /type="submit"/.test(b.attributes)).map((b) => b.text),
      [send],
    );
  });

  test(`"${opener}" says whether the form is open, and "${back}" returns to it`, async () => {
    const Form = await load();
    open = false;
    focused = 0;
    const closed = html(Form);
    const id = closed.match(/aria-controls="([^"]+)"/)?.[1];
    assert.match(closed, /aria-expanded="false"/);
    assert.match(closed, new RegExp(`<form id="${id}" hidden=""`));

    assert.ok(click(screen(Form), opener));
    const opened = html(Form);
    assert.match(opened, /aria-expanded="true"/);
    assert.match(opened, new RegExp(`<form id="${id}" class=`));

    assert.ok(click(screen(Form), back));
    assert.equal(html(Form), closed);
    assert.equal(focused, 1);
    assert.doesNotMatch(closed, /verstuurd|aangevraagd/i);
  });
}
