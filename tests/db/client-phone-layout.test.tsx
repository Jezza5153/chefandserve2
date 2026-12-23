/** The client portal on a phone: what a button or a bar at the bottom may lie over. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { OnboardingWizard } from "@/app/(client)/client/onboarding/OnboardingWizard";
import ClientLayout, { metadata } from "@/app/(client)/layout";
import { env } from "@/lib/env";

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

/** The room under this text, in pixels. The menu and the bar of the phone itself come on top of it. */
const roomUnder = (html: string, text: string) =>
  Number(around(html, text).join(" ").match(/pb-\[calc\((\d+)rem\+var\(--bottom-nav,env\(safe-area-inset-bottom\)\)\)\]/)?.[1]) * 16;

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

test("with the new menu at the bottom, the button of the assistant and the end of a page stay above it", async (t) => {
  env.CLIENT_PORTAL_NEW_ENABLED = "true";
  t.after(() => void delete (env as Record<string, unknown>).CLIENT_PORTAL_NEW_ENABLED);
  await makeClient({ userId: (await signIn({ user: { kind: "client" } })).id });
  assistantOn(t, undefined, { AI_AUDIENCE: "client" });
  const html = await screen();
  // The menu is 56 px and the strip of the phone high, and says so to everything that stands at the bottom.
  const menu = html.match(/<nav class="fixed inset-x-0 bottom-0([^"]*)".*?<\/nav>/s)!;
  assert.match(menu[1]!, /pb-\[env\(safe-area-inset-bottom\)\]/);
  assert.match(menu[0], /min-h-\[56px\]/);
  assert.match(html, /\[--bottom-nav:calc\(56px\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(around(html, ASSISTANT).join(" "), /bottom-\[calc\(var\(--lift\)\+var\(--bottom-nav/);
  assert.ok(roomUnder(html, "Vragen of haast?") >= 56 + 20);
  // With large letters on a small phone a word breaks inside its own tab.
  const labels = [...menu[0].matchAll(/<span class="([^"]*)">(?=(?:Vandaag|Uren tekenen|Shifts|Aanvragen|Meer)<)/g)];
  assert.equal(labels.length, 5);
  for (const [, classes] of labels) assert.match(classes!, /\[overflow-wrap:anywhere\]/);
  // And in this order over each other: the agreement, the assistant, the menu.
  const layers = ["Akkoord en doorgaan", ASSISTANT, 'aria-label="Meer menu"'].map((text) => layer(around(html, text)));
  assert.deepEqual(layers, layers.toSorted((a, b) => b - a));
});

test("the onboarding has its button above the menu at the bottom of a phone", async (t) => {
  env.CLIENT_PORTAL_NEW_ENABLED = "true";
  t.after(() => void delete (env as Record<string, unknown>).CLIENT_PORTAL_NEW_ENABLED);
  await makeClient({ userId: (await signIn({ user: { kind: "client" } })).id });
  const form = { id: "f", slug: "f", title: "Onboarding", description: null, version: 1, sections: [] };
  const wizard = <OnboardingWizard form={form} initial={{}} submitted={false} r2Configured={false} />;
  const html = await show(await ClientLayout({ children: wizard }), "/client/onboarding");
  assert.match(html, /<nav class="fixed inset-x-0 bottom-0/);
  const bar = around(html, "Verstuur onboarding");
  assert.ok(bar.some((c) => /\bfixed\b.*bottom-\[var\(--bottom-nav,/.test(c)), bar.join(" | "));
  assert.ok(layer(bar) > layer(around(html, 'aria-label="Meer menu"')));
});

test("the portal has a Dutch name, and a long company name does not push the page wider than the phone", async () => {
  assert.deepEqual((metadata.title as { default: string }).default, "Klantportaal");
  const name = "Grandhotelrestaurantenzalencentrum";
  await makeClient({ userId: (await signIn({ user: { kind: "client", name } })).id });
  const row = around(await screen(), name);
  assert.ok(row.some((c) => /\bflex-wrap\b/.test(c)));
  assert.match(row.at(-2)!, /min-w-0.*break-words/);
});
