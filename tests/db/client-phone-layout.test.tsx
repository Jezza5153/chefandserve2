/** The client portal on a phone: what the assistant's button may lie over. */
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

test("the agreement lies over the assistant's button, and the button over nothing at the end of a page", async (t) => {
  await makeClient({ userId: (await signIn({ user: { kind: "client" } })).id });
  const without = await screen();
  assert.ok(!without.includes(ASSISTANT));
  assert.ok(around(without, "Laatste regel").some((c) => /\bpb-8\b/.test(c)));

  assistantOn(t, undefined, { AI_AUDIENCE: "client" });
  const html = await screen();
  assert.ok(layer(around(html, "Akkoord en doorgaan")) > layer(around(html, ASSISTANT)));
  // The button is 56 px high and stands 20 px above the bottom, or above the bar of the phone itself.
  const room = around(html, "Laatste regel").join(" ").match(/pb-\[calc\((\d+)rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.ok(Number(room?.[1]) * 16 >= 56 + 20);
});
