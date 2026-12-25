/** Logging out: what the phone kept goes first, also without a connection. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { stubModule } from "../_support/preload";

// No browser here to press a button in: the form is called by hand, with its state in this file.
const states: unknown[] = [];
let busy: Promise<void> = Promise.resolve();
stubModule("react", {
  ...React,
  useState: (start: unknown) => [start, (next: unknown) => void states.push(next)],
  useTransition: () => [false, (run: () => Promise<void>) => void (busy = run())],
});

let did: string[];
beforeEach(() => {
  did = [];
  states.length = 0;
  Object.assign(globalThis, {
    caches: {
      keys: async () => ["cs-files-v2", "cs-chef-1", "cs-chef-v1"],
      delete: async (name: string) => void did.push(`wiped ${name}`),
    },
  });
});

async function logOut(action: () => Promise<void>) {
  const { SignOutButton } = await import("@/app/(admin)/_components/SignOutButton");
  const form = SignOutButton({ action, label: "Uitloggen", failed: "Nog niet uitgelogd" });
  let stopped = false;
  form.props.onSubmit({ preventDefault: () => (stopped = true) });
  assert.ok(stopped);
  await busy;
}

test("the kept pages are gone before the server is asked to end the login", async () => {
  await logOut(async () => void did.push("logged out"));
  assert.deepEqual(did, ["wiped cs-chef-1", "wiped cs-chef-v1", "logged out"]);
  assert.deepEqual(states, []);
});

test("looking along as somebody ends first: some pages refuse everything until then", async () => {
  const outside = globalThis.fetch;
  Object.assign(globalThis, {
    fetch: async (address: string, init: RequestInit) => void did.push(`${init.method} ${address}`),
  });
  try {
    await logOut(async () => void did.push("logged out"));
  } finally {
    globalThis.fetch = outside;
  }
  assert.deepEqual(did.slice(-2), ["POST /api/impersonate/stop", "logged out"]);
});

test("without a connection the kept pages are gone too, and the chef reads that the login still stands", async () => {
  await logOut(() => Promise.reject(new TypeError("Failed to fetch")));
  assert.deepEqual(did, ["wiped cs-chef-1", "wiped cs-chef-v1"]);
  assert.deepEqual(states, [true]);
});

test("the way to the login page goes on", async () => {
  const { redirect } = await import("next/navigation");
  await assert.rejects(logOut(async () => redirect("/login")), /NEXT_REDIRECT/);
  assert.deepEqual(states, []);
});

test("a phone that cannot wipe still logs out", async () => {
  Object.assign(globalThis, { caches: { keys: () => Promise.reject(new Error("no storage")) } });
  await logOut(async () => void did.push("logged out"));
  assert.deepEqual(did, ["logged out"]);
});

test("the button is in the language of the chef", async () => {
  stubModule("@/lib/auth", { signOut: async () => undefined });
  const { SignOutLink } = await import("@/app/(admin)/_components/SignOutLink");
  assert.match(renderToStaticMarkup(SignOutLink({})), /Uitloggen/);
  assert.match(renderToStaticMarkup(SignOutLink({ locale: "en" })), /Log out/);
});
