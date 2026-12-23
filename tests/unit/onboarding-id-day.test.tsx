/** The last day of an ID that the office already read from the ID: another day typed in the onboarding is not kept, and the chef hears it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";

import { stubModule } from "../_support/preload";

// No browser here to press a button in: the form is called by hand, and what it wants to remember lands here.
const said: { kind: string; msg: string }[] = [];
const filledIn: Record<string, unknown> = {};
let busy: Promise<void> = Promise.resolve();
stubModule("react", {
  ...React,
  useMemo: (make: () => unknown) => make(),
  useState: (start: unknown) => [
    typeof start === "function" ? start() : start,
    (next: unknown) => {
      if (typeof next === "function") Object.assign(filledIn, next({}));
      else if (next && typeof next === "object" && "msg" in next) said.push(next as { kind: string; msg: string });
    },
  ],
  useTransition: () => [false, (run: () => Promise<void>) => void (busy = run())],
});
let kept: () => Promise<string | null>;
stubModule("@/app/(chef)/chef/documenten/actions", { fileArrived: async () => {}, savedIdDay: () => kept() });
stubModule("@/app/(chef)/chef/onboarding/actions", { saveDraftAction: async () => ({ ok: true }) });

type Node = { type?: unknown; props?: { children?: unknown; onClick?: () => void } } | string | null | undefined;
function button(tree: unknown, text: string): () => void {
  const queue = [tree];
  while (queue.length) {
    const node = queue.shift() as Node | Node[];
    if (Array.isArray(node)) queue.push(...node);
    else if (node && typeof node === "object") {
      if (node.type === "button" && node.props?.children === text) return node.props.onClick!;
      queue.push(node.props?.children);
    }
  }
  throw new Error(`No button "${text}"`);
}

/** Saves the form with this last day in it. */
async function save(typed: string) {
  const { OnboardingWizard } = await import("@/app/(chef)/chef/onboarding/OnboardingWizard");
  const field = {
    id: "day", key: "day", kind: "system" as const, systemKey: "chef.id_expires_at", type: "date" as const, label: "Einddatum ID",
    helpText: null, placeholder: null, required: false, isVisible: true, isSensitive: false, options: [], validation: null, documentType: null,
  };
  const form = { id: "f", slug: "f", title: "Onboarding", description: null, version: 1, sections: [{ id: "s", title: "ID", description: null, fields: [field] }] };
  const initial = { day: { value: typed, filled: true, filename: null } };
  said.length = 0;
  for (const key of Object.keys(filledIn)) delete filledIn[key];
  button(OnboardingWizard({ form: form as never, initial, submitted: false, r2Configured: false }), "Bewaar concept")();
  await busy;
  return said.at(-1)!;
}

test("a day that was not kept is named, and the form shows the one that stands", async () => {
  kept = async () => "2029-05-01";
  const { kind, msg } = await save("2031-01-01");
  assert.equal(kind, "ok");
  assert.match(msg, /^Concept opgeslagen\..*einddatum van je ID is niet aangepast.*Stuur dan een kopie/);
  assert.equal(filledIn.day, "2029-05-01");
});

test("a day that was kept, or that cannot be looked up, needs no word", async () => {
  for (const answer of [async () => "2031-01-01", async () => null, () => Promise.reject(new Error("no connection"))]) {
    kept = answer;
    assert.doesNotMatch((await save("2031-01-01")).msg, /einddatum/);
  }
});
