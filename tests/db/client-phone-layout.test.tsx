/** The client portal on a phone: what a button or a bar at the bottom may lie over. */
import assert from "node:assert/strict";
import { test } from "node:test";

import ClientLayout from "@/app/(client)/layout";

import { useDatabase } from "../_support/db";
import { makeClient, signIn } from "../_support/factories";
import { assistantOn } from "./_assistant";
import { show } from "./_chef-portal";

useDatabase();

const ASSISTANT = 'aria-label="Assistent openen"';
const screen = async () => show(await ClientLayout({ children: <p>Laatste regel</p> }), "/client");

/** The classes of the elements around the first place where `text` stands. */
const around = (html: string, text: string) =>
  [...html.slice(0, html.indexOf(text) + text.length).matchAll(/class="([^"]*)"/g)].map((m) => m[1]!);
const layer = (classes: string[]) => Number(classes.filter((c) => /\bz-/.test(c)).at(-1)!.match(/\bz-\[?(\d+)/)![1]);

/** The room under this text, in pixels. The bar of the phone itself comes on top of it. */
const roomUnder = (html: string, text: string) =>
  Number(around(html, text).join(" ").match(/pb-\[calc\((\d+)rem\+env\(safe-area-inset-bottom\)\)\]/)?.[1]) * 16;

test("the agreement lies over the assistant's button, and the button over nothing at the end of a page", async (t) => {
  await makeClient({ userId: (await signIn({ user: { kind: "client" } })).id });
  const without = await screen();
  assert.ok(!without.includes(ASSISTANT));
  // The bar of the onboarding is 76 px high, with or without the assistant.
  assert.ok(roomUnder(without, "Vragen of haast?") >= 76);

  assistantOn(t, undefined, { AI_AUDIENCE: "client" });
  const html = await screen();
  assert.ok(layer(around(html, "Akkoord en doorgaan")) > layer(around(html, ASSISTANT)));
  // The button is 56 px high and stands 20 px above the bottom, or above the bar of the phone itself.
  for (const text of ["Laatste regel", "Vragen of haast?"]) assert.ok(roomUnder(html, text) >= 56 + 20, text);
});
