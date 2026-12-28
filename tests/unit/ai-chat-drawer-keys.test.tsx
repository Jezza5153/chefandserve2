/** The keyboard in a drawer of the dashboard: where it goes when the drawer opens, on Tab, and when it closes. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import * as React from "react";

import { stubModule } from "../_support/preload";

// No browser here: the drawer is called by hand, with a page of a few loose parts.
let refs: { current: unknown }[];
let open: () => () => void;
stubModule("react", {
  ...React,
  useRef: () => refs[refs.push({ current: null }) - 1],
  useEffect: (run: () => () => void) => void (open = run),
});
const went: string[] = [];
stubModule("next/navigation", { useRouter: () => ({ push: (href: string) => void went.push(href) }) });

type Key = { key: string; shiftKey?: boolean; preventDefault: () => void };
const page = { active: null as unknown, chat: false, keydown: null as ((key: Key) => void) | null, scroll: { overflow: "" } };
type Part = { offsetParent: object; focus: () => void };
/** Something on the page that can have the focus, unless it is closed off. */
const part = (closedOff = () => false): Part => {
  const self: Part = { offsetParent: {}, focus: () => void (closedOff() || (page.active = self)) };
  return self;
};

beforeEach(() => {
  refs = [];
  went.length = 0;
  Object.assign(page, { active: null, chat: false, keydown: null, scroll: { overflow: "" } });
  Object.assign(globalThis, {
    document: {
      body: { style: page.scroll },
      get activeElement() {
        return page.active;
      },
      querySelector: () => (page.chat ? {} : null),
      addEventListener: (_: string, heard: (key: Key) => void) => void (page.keydown = heard),
      removeEventListener: () => void (page.keydown = null),
    },
  });
});

/** A dashboard with one card on it, and the drawer that this card opened. */
async function drawer({ chat }: { chat: boolean }) {
  const { DrawerShell } = await import("@/components/dashboard/drawer/DrawerShell");
  DrawerShell({ title: "Open dienst", closeHref: "/admin/business", children: null });
  let inert = false;
  const behind = {
    tagName: "SECTION",
    children: [],
    matches: () => false,
    querySelector: () => null,
    hasAttribute: () => inert,
    setAttribute: () => void (inert = true),
    removeAttribute: () => void (inert = false),
  };
  const dialog: Record<string, unknown> = { tagName: "DIV" };
  dialog.parentElement = { tagName: "BODY", children: [behind, dialog] };
  const card = part(() => inert);
  const [first, last] = [part(), part()];
  const panel = { ...part(), querySelectorAll: () => [first, last] };
  panel.focus = () => void (page.active = panel);
  Object.assign(page, { active: card, chat });
  refs[0]!.current = dialog;
  refs[1]!.current = panel;
  const close = open();
  /** True: the drawer decided where the focus goes, and not the browser. */
  const press = (key: string, shiftKey = false) => {
    let taken = false;
    page.keydown!({ key, shiftKey, preventDefault: () => (taken = true) });
    return taken;
  };
  return { card, panel, first, last, press, close, closedOff: () => inert };
}

test("opening brings the keyboard into the drawer and closes off the page, closing gives both back", async () => {
  const { card, panel, close, closedOff } = await drawer({ chat: true });
  assert.deepEqual([page.active === panel, closedOff(), page.scroll.overflow], [true, true, "hidden"]);
  close();
  assert.deepEqual([page.active === card, closedOff(), page.scroll.overflow], [true, false, ""]);
});

test("Tab goes on from the drawer to the chat, and stays in the drawer when there is no chat", async () => {
  const beside = await drawer({ chat: true });
  page.active = beside.last;
  assert.equal(beside.press("Tab"), false);
  refs = [];
  const alone = await drawer({ chat: false });
  page.active = alone.last;
  assert.deepEqual([alone.press("Tab"), page.active === alone.first], [true, true]);
  assert.deepEqual([alone.press("Tab", true), page.active === alone.last], [true, true]);
});

test("Escape goes back to the dashboard", async () => {
  const { press } = await drawer({ chat: true });
  press("Escape");
  assert.deepEqual(went, ["/admin/business"]);
});
