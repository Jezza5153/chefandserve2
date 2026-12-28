/** Somebody who just took the agreement back reads that, and is not asked for it again on top of it. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import * as navigation from "next/navigation";
import * as React from "react";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { stubModule } from "../_support/preload";
import { show } from "./_chef-portal";

/** There is no browser here. The window is called by hand; the page it is on, and what it remembers, stand here. */
const START = { byHand: false, path: "", html: "", viewingAs: false, takenBack: false };
const screen = { ...START };
stubModule("react", {
  ...React,
  useSyncExternalStore: (_: unknown, now: () => unknown) => now(),
  useState: (first: unknown) =>
    screen.byHand ? [screen.takenBack, (next: boolean) => void (screen.takenBack = next)] : React.useState(first),
  useLayoutEffect: (run: () => void) => void (screen.byHand && run()),
});
stubModule("next/navigation", { ...navigation, usePathname: () => screen.path });

useDatabase();
const browser = globalThis as { document?: unknown };
afterEach(() => {
  Object.assign(screen, START);
  delete browser.document;
});

/** What asks for the agreement on the page as it stands now. */
async function asks(enforce: boolean) {
  const { AgreeAgain, ConsentGate, ConsentWindow } = await import("@/components/ConsentGate");
  browser.document = {
    querySelector: () => (screen.viewingAs ? {} : null),
    getElementById: (id: string) => (screen.html.includes(`id="${id}"`) ? {} : null),
  };
  screen.byHand = true;
  const gate = () => ConsentGate({ enforce, privacyHref: "/privacy", acceptAction: async () => {} });
  gate();
  const shown = gate();
  screen.byHand = false;
  delete browser.document;
  if (shown?.type === AgreeAgain) return "one line";
  return shown?.type === ConsentWindow ? "the window" : shown;
}

for (const portal of ["chef", "client"] as const) {
  test(`a ${portal} who took the agreement back gets one line on that page, and the window on another`, async () => {
    const { recordConsent } = await import("@/lib/consent");
    const { takeBackAgreement } = await import("@/lib/domain/consent-withdrawal");
    const { default: Privacy } =
      portal === "chef" ? await import("@/app/(chef)/chef/privacy/page") : await import("@/app/(client)/client/privacy/page");
    const user = await signIn({ role: portal, grants: [], user: { kind: portal } });
    const visit = async () => {
      screen.path = `/${portal}/privacy`;
      screen.html = await show(await Privacy({ searchParams: Promise.resolve({}) }), screen.path);
    };

    await visit();
    assert.equal(await asks(true), "the window");
    await recordConsent({ userId: user.id, kind: portal });
    await takeBackAgreement({ userId: user.id, portal });
    await visit();
    assert.equal(await asks(true), "one line");
    assert.equal(await asks(false), null);
    screen.viewingAs = true;
    assert.equal(await asks(true), "the window");

    Object.assign(screen, { path: `/${portal}`, html: "", viewingAs: false });
    assert.equal(await asks(false), "the window");
  });
}
