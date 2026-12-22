/** Who gets the assistant: AI_AUDIENCE says so, for the button and for the server. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ReactNode } from "react";

import AdminLayout from "@/app/(admin)/layout";
import AssistantPage from "@/app/(admin)/admin/assistant/page";
import AgendaPage from "@/app/(admin)/admin/business/agenda/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import ChefLayout from "@/app/(chef)/layout";
import ClientLayout from "@/app/(client)/layout";
import { ActionCardView } from "@/components/ai/ActionCardView";
import { OpenShiftDrawer } from "@/components/dashboard/drawer/OpenShiftDrawer";
import { assistantReady } from "@/lib/ai/read-model/assistant-ready";
import { rememberSupplierBlock, supplierBlock } from "@/lib/ai/supplier-block";
import { recordConsent } from "@/lib/consent";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeClient, makeShift, signIn } from "../_support/factories";
import { actionOf, chefLogin, show, words } from "./_chef-portal";
import { assistantOn, decide, open, send, sendPortal, settings } from "./_assistant";

useDatabase();

const BUTTON = 'aria-label="Assistent openen"';
const CHIPS = "Vraag de AI";
const page = <p>Pagina</p>;
const search = { searchParams: Promise.resolve({}) } as never;

async function clientLogin() {
  const user = await signIn({ user: { kind: "client" } });
  return makeClient({ userId: user.id });
}
const has = async (part: string, screen: ReactNode, path: string) => (await show(screen, path)).includes(part);

test("with a working key and nothing else set, only the owner has the assistant", async (t) => {
  const calls = assistantOn(t);

  await clientLogin();
  assert.equal(await has(BUTTON, await ClientLayout({ children: page }), "/client"), false);
  assert.equal((await sendPortal({ text: "Dag" })).status, 403);
  assert.equal((await open()).status, 403);

  await chefLogin();
  assert.equal(await has(BUTTON, await ChefLayout({ children: page }), "/chef"), false);
  assert.equal((await sendPortal({ text: "Dag" })).status, 403);

  await signIn({ role: "planner" });
  assert.equal(await has(BUTTON, await AdminLayout({ children: page }), "/admin"), false);
  assert.equal(await has(CHIPS, await PlanningPage(search), "/admin/planning"), false);
  assert.equal((await send({ text: "Dag" })).status, 403);
  assert.equal(calls.length, 0);

  await signIn({ role: "owner", grants: [] });
  assert.equal(await has(BUTTON, await AdminLayout({ children: page }), "/admin"), true);
  assert.equal((await send({ text: "Dag" })).status, 200);
});

test("everybody on the list has a button that works", async (t) => {
  assistantOn(t, ["Dag."], { AI_AUDIENCE: "owner, planner, chef, client" });
  await clientLogin();
  assert.equal(await has(BUTTON, await ClientLayout({ children: page }), "/client"), true);
  assert.equal((await sendPortal({ text: "Dag" })).status, 200);

  await chefLogin();
  assert.equal(await has(BUTTON, await ChefLayout({ children: page }), "/chef"), true);
  assert.equal((await sendPortal({ text: "Dag" })).status, 200);

  await signIn({ role: "planner" });
  assert.equal(await has(BUTTON, await AdminLayout({ children: page }), "/admin"), true);
  assert.equal(await has(CHIPS, await PlanningPage(search), "/admin/planning"), true);
  assert.equal((await send({ text: "Dag" })).status, 200);
});

test("the older switches for planners and chefs change nothing", async (t) => {
  assistantOn(t);
  process.env.PLANNER_AI_ENABLED = "true";
  t.after(() => void delete process.env.PLANNER_AI_ENABLED);
  await signIn({ role: "planner", grants: [] });
  assert.equal((await send({ text: "Dag" })).status, 403);
});

test("a chef who still has to agree with the use of their data has no assistant yet", async (t) => {
  const calls = assistantOn(t, ["Dag."], { AI_AUDIENCE: "owner,chef" });
  process.env.AVG_CONSENT_ENFORCED = "true";
  t.after(() => void delete process.env.AVG_CONSENT_ENFORCED);
  const { user } = await chefLogin();
  assert.equal(await assistantReady(["chef"]), false);
  assert.equal((await sendPortal({ text: "Dag" })).status, 403);
  assert.equal((await open()).status, 403);
  assert.equal(calls.length, 0);

  await recordConsent({ userId: user.id, kind: "chef" });
  assert.equal(await assistantReady(["chef"]), true);
  assert.equal((await sendPortal({ text: "Dag" })).status, 200);
});

test("the office does not get the chat of a portal, and a portal not the chat of the office", async (t) => {
  assistantOn(t, ["Dag."], { AI_AUDIENCE: "owner,planner,chef,client" });
  await chefLogin();
  assert.equal((await send({ text: "Dag" })).status, 403);
  await signIn({ role: "owner" });
  assert.equal((await sendPortal({ text: "Dag" })).status, 403);
  // An administrator who looks along in a portal sees no button that would not work.
  assert.equal(await assistantReady(["client"]), false);
});

test("a role without a place on the list has no assistant", async (t) => {
  assistantOn(t, ["Dag."], { AI_AUDIENCE: "owner,planner,chef,client" });
  await signIn({ role: "finance", grants: [] });
  assert.equal((await send({ text: "Dag" })).status, 403);
  assert.equal(await assistantReady(), false);
});

test("the question chips are only there when a question can be answered", async (t) => {
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id });
  await signIn({ role: "owner" });
  const chips = async () => [
    await has(CHIPS, await AgendaPage(search), "/admin/business/agenda"),
    await has(CHIPS, await OpenShiftDrawer({ shiftId: shift.id }), "/admin/business"),
  ];
  assistantOn(t);
  assert.deepEqual(await chips(), [true, true]);
  // Switched on, but without a key nobody answers.
  settings(t, { OPENAI_API_KEY: undefined });
  assert.deepEqual(await chips(), [false, false]);
});

test("the owner reads that the credit is used up, and tries again after topping up", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  await rememberSupplierBlock("no_credit");
  const screen = await AssistantPage();
  assert.match(words(await show(screen, "/admin/assistant")), /is het tegoed voor het taalmodel op\. Vul het aan .* Probeer opnieuw/);
  assert.equal(await has(BUTTON, await AdminLayout({ children: page }), "/admin"), false);

  await actionOf(screen, { button: "Probeer opnieuw" })(new FormData());
  assert.equal(await supplierBlock(), null);
  assert.ok(!words(await show(await AssistantPage(), "/admin/assistant")).includes("tegoed"));
  assert.equal((await send({ text: "Dag" })).status, 200);
});

test("the way to a waiting action stays open when no question can be asked", async (t) => {
  const client = await makeClient();
  assistantOn(t, [{ tools: [["email.send_to_client", { clientId: client.id, subject: "s", body: "b" }]] }]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Mail" });
  await rememberSupplierBlock("no_credit");
  assert.equal(await has(BUTTON, await AdminLayout({ children: page }), "/admin"), true);
  await decide(actions![0]!.id, "cancel");
  assert.equal(await has(BUTTON, await AdminLayout({ children: page }), "/admin"), false);
});

test("a setting that cannot work switches the assistant off, and the owner reads which one", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  const wrong: [Partial<typeof env>, RegExp][] = [
    [{ OPENAI_MODEL: "gpt-99" }, /gpt-99.* staat niet in de prijslijst/],
    [{ OPENAI_MODEL: "gpt-5.4", OPENAI_FALLBACK_MODEL: "claude-haiku-5-5" }, /claude-haiku-5-5.* staat niet/],
    [{ OPENAI_FALLBACK_MODEL: undefined, AI_PROVIDER: "gemini" }, /AI_PROVIDER kent alleen/],
    [{ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" }, /nog niet gebouwd/],
    [{ AI_PROVIDER: "fake", VERCEL_ENV: "production" }, /mag niet op de echte site/],
    [{ AI_PROVIDER: "openai", VERCEL_ENV: undefined, OPENAI_API_KEY: "sk-ant-test" }, /hoort niet bij AI_PROVIDER/],
  ];
  for (const [values, text] of wrong) {
    settings(t, values);
    assert.match(words(await show(await AssistantPage(), "/admin/assistant")), text);
    assert.equal(await has(BUTTON, await AdminLayout({ children: page }), "/admin"), false);
    const reply = await send({ text: "Dag" });
    assert.deepEqual([reply.status, reply.error], [503, "De assistent staat uit."]);
  }
});

test("the stand-in answers without a key, away from the real site", async (t) => {
  // A staging site of its own is a "production" project for Vercel; APP_ENV says what it is.
  const calls = assistantOn(t, ["Dag."], {
    AI_PROVIDER: "fake",
    OPENAI_API_KEY: undefined,
    VERCEL_ENV: "production",
    APP_ENV: "staging",
  });
  await signIn({ role: "owner" });
  const reply = await send({ text: "Hoe laat?" });
  assert.match(reply.messages!.at(-1)!.content, /zonder taalmodel.*Hoe laat\?/);
  assert.equal(calls.length, 0);
});

test("the card shows every receiver and the text with its line breaks, and asks for a yes", async () => {
  const card = {
    title: "Mail naar Hotel Noord",
    risk: "outbound" as const,
    lines: [{ label: "Onderwerp", value: "Morgen" }],
    recipients: ["Hotel Noord <a@test.invalid>", "Hotel Noord <b@test.invalid>"],
    text: "Regel een\n\nRegel twee",
  };
  const view = { id: "1", card, outcome: null };
  const html = await show(<ActionCardView action={{ ...view, status: "pending" }} busy={false} onDecide={() => {}} />);
  assert.match(html, /whitespace-pre-wrap[^>]*>Regel een\n\nRegel twee</);
  for (const word of ["Onderwerp", "Morgen", "a@test.invalid", "b@test.invalid", "Goedkeuren", "Annuleren"]) {
    assert.ok(html.includes(word), word);
  }
  const running = await show(
    <ActionCardView action={{ ...view, status: "running", outcome: "Dit wordt nu uitgevoerd." }} busy={false} onDecide={() => {}} />,
  );
  assert.ok(running.includes("Dit wordt nu uitgevoerd.") && !running.includes("Goedkeuren"));
});
