/** Filling in the onboarding with a bad connection: nothing typed gets lost. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";

import { stubModule } from "../_support/preload";

// No browser here to press a button in: the form is called by hand, with its state in this file.
const states: unknown[] = [];
let busy: Promise<void> = Promise.resolve();
stubModule("react", {
  ...React,
  useMemo: (make: () => unknown) => make(),
  useState: (start: unknown) => [typeof start === "function" ? start() : start, (next: unknown) => void states.push(next)],
  useTransition: () => [false, (run: () => Promise<void>) => void (busy = run())],
});

let answer: () => Promise<unknown>;
const actions = { saveDraftAction: () => answer(), submitOnboardingAction: () => answer(), requestOnboardingUpload: () => answer() };
stubModule("@/app/(chef)/chef/onboarding/actions", actions);
stubModule("@/app/(client)/client/onboarding/actions", actions);

type Node = { type?: unknown; props?: { children?: unknown; onClick?: () => void } } | string | null | undefined;

/** Presses the button with this text and waits for what it does. Gives back what the form then remembers. */
async function press(tree: unknown, text: string): Promise<string> {
  const queue = [tree];
  states.length = 0;
  while (queue.length) {
    const node = queue.shift() as Node | Node[];
    if (Array.isArray(node)) queue.push(...node);
    else if (node && typeof node === "object") {
      if (node.type === "button" && node.props?.children === text) {
        node.props.onClick!();
        await busy;
        return JSON.stringify(states);
      }
      queue.push(node.props?.children);
    }
  }
  throw new Error(`No button "${text}"`);
}

const empty = {
  form: { id: "f", slug: "f", title: "Onboarding", description: null, version: 1, sections: [] },
  initial: {}, submitted: false, r2Configured: false,
};

for (const who of ["chef", "client"] as const) {
  const screen = async () => {
    const { OnboardingWizard } =
      who === "chef"
        ? await import("@/app/(chef)/chef/onboarding/OnboardingWizard")
        : await import("@/app/(client)/client/onboarding/OnboardingWizard");
    return OnboardingWizard(empty);
  };

  test(`${who}: without a connection the form stays and says it was not saved or sent`, async () => {
    answer = () => Promise.reject(new TypeError("Failed to fetch"));
    assert.match(await press(await screen(), "Bewaar concept"), /Opslaan mislukt\. Probeer het opnieuw/);
    assert.match(await press(await screen(), "Verstuur onboarding"), /Versturen mislukt\. Probeer het opnieuw/);
  });

  test(`${who}: somebody who has to log in again goes to the login page`, async () => {
    const { redirect } = await import("next/navigation");
    answer = async () => redirect("/login");
    await assert.rejects(press(await screen(), "Bewaar concept"), /NEXT_REDIRECT/);
  });
}
