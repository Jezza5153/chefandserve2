/** The chef and client portal on a phone: which fixed button or bar lies where, and the menu. */
import assert from "node:assert/strict";
import { test } from "node:test";

import postcss from "postcss";
import type { ReactNode } from "react";
import tailwind from "tailwindcss";

import ChefCalendarPage from "@/app/(chef)/chef/calendar/page";
import DeclaratiesPage from "@/app/(chef)/chef/declaraties/page";
import DocumentenPage from "@/app/(chef)/chef/documenten/page";
import ChefError from "@/app/(chef)/chef/error";
import ChefHoursFormPage from "@/app/(chef)/chef/hours/[placementId]/page";
import ChefHoursPage from "@/app/(chef)/chef/hours/page";
import ChefLoading from "@/app/(chef)/chef/loading";
import ChefHomePage from "@/app/(chef)/chef/page";
import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import ChefLayout from "@/app/(chef)/layout";
import { OnboardingWizard as ChefOnboarding } from "@/app/(chef)/chef/onboarding/OnboardingWizard";
import { OnboardingWizard as ClientOnboarding } from "@/app/(client)/client/onboarding/OnboardingWizard";
import { AssistantWidget } from "@/components/ai/AssistantWidget";
import { recordAiFailure } from "@/lib/ai/circuit-breaker";
import { recordAiUsage } from "@/lib/ai/read-model/ai-usage";
import { db } from "@/lib/db/client";
import { businessSettings, chefDocuments } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import { site } from "@/lib/site";
import type { FormDTO } from "@/lib/forms/types";

import tailwindConfig from "../../tailwind.config";
import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makeJob } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";

useDatabase();

const SAFE_AREA = 34; // The strip at the bottom of an iPhone without a home button.
const ACTION_BAR = 76; // Measured at 320 and 375 px wide, where the button text takes two lines.

const form = { id: "f", slug: "f", title: "Onboarding", description: null, sections: [] } as unknown as FormDTO;
const wizard = { form, initial: {}, submitted: false, r2Configured: false };

/** The pixels between the bottom of a phone screen and each fixed element, from Tailwind's own CSS. */
async function phone(html: string) {
  const { root } = await postcss([tailwind({ ...tailwindConfig, content: [{ raw: html }] })]).process(
    "@tailwind utilities",
    { from: undefined },
  );
  const rules = new Map<string, Record<string, string>>();
  root.each((node) => {
    // Rules for wider screens sit inside @media and are left out.
    if (node.type !== "rule") return;
    const found = (rules.get(node.selector) ?? {}) as Record<string, string>;
    node.walkDecls((d) => void (found[d.prop] = d.value));
    rules.set(node.selector.replace(/\\2c /g, ",").replace(/\\/g, "").slice(1), found);
  });
  const style = (classes: string): Record<string, string> =>
    Object.assign({}, ...classes.split(/\s+/).map((c) => rules.get(c) ?? {}));
  const variables = style([...html.matchAll(/class="([^"]*\[--bottom-nav[^"]*)"/g)].map((m) => m[1]).join(" "));

  const pixels = (value: string, own: Record<string, string>): number => {
    const plain = value
      .replace("env(safe-area-inset-bottom)", `${SAFE_AREA}px`)
      .replace(/var\((--[\w-]+)(?:,\s*([^()]*))?\)/g, (_, name, other) => `(${own[name] ?? variables[name] ?? other})`)
      .replace(/env\(safe-area-inset-bottom\)/g, `${SAFE_AREA}px`)
      .replace(/calc/g, "")
      .replace(/([\d.]+)rem/g, (_, n) => String(Number(n) * 16))
      .replace(/px/g, "");
    assert.match(plain, /^[\d.+\-*/() ]+$/, `cannot read ${value}`);
    return Number(new Function(`return ${plain}`)());
  };

  /** The fixed element around the first place where `text` stands. */
  return (text: string) => {
    const before = html.slice(0, html.indexOf(text) + text.length);
    const classes = [...before.matchAll(/class="([^"]*)"/g)].map((m) => m[1]!).filter((c) => /(^|\s)fixed(\s|$)/.test(c)).at(-1)!;
    const own = style(classes);
    return {
      bottom: pixels(own.bottom ?? own.inset!, own),
      padding: pixels(own["padding-bottom"] ?? "0px", own),
      layer: Number(own["z-index"]),
    };
  };
}

async function chefScreen(page: ReactNode, path: string) {
  return show(await ChefLayout({ children: page }), path);
}

/** Switch the chef assistant on, with everything it needs to answer. */
function assistantOn(t: { after: (fn: () => void) => void }, more: Partial<typeof env> = {}) {
  const before = { ...env };
  Object.assign(env, { AI_ENABLED: "true", AI_AUDIENCE: "chef,client", OPENAI_API_KEY: "sk-test", ...more });
  t.after(() => {
    for (const key of Object.keys(env)) delete (env as Record<string, unknown>)[key];
    Object.assign(env, before);
  });
}
const ASSISTANT = 'aria-label="Assistent openen"';

test("chef onboarding: the send button stands above the menu, the assistant above the send button", async (t) => {
  assistantOn(t);
  await chefLogin();
  const at = await phone(await chefScreen(<ChefOnboarding {...wizard} />, "/chef/onboarding"));
  const menu = at('aria-label="Meer menu"');
  assert.deepEqual([menu.bottom, menu.padding], [0, SAFE_AREA]);
  const menuTop = 56 + SAFE_AREA;
  assert.ok(at("Verstuur onboarding").bottom >= menuTop);
  assert.ok(at("Bewaar concept").bottom >= menuTop);
  assert.ok(at(ASSISTANT).bottom >= menuTop + ACTION_BAR);
});

test("other chef pages: the assistant's button stands above the menu", async (t) => {
  assistantOn(t);
  await chefLogin();
  const at = await phone(await chefScreen(<p>Pagina</p>, "/chef"));
  assert.ok(at(ASSISTANT).bottom >= 56 + SAFE_AREA);
});

test("the agreement a chef still has to give lies over the assistant's button", async (t) => {
  assistantOn(t);
  await chefLogin();
  const at = await phone(await chefScreen(<p>Pagina</p>, "/chef"));
  assert.ok(at("Akkoord en doorgaan").layer > at(ASSISTANT).layer);
  assert.ok(at(ASSISTANT).layer > at('aria-label="Meer menu"').layer);

  // Required: then only the privacy page is open, and the assistant waits for the agreement.
  process.env.AVG_CONSENT_ENFORCED = "true";
  t.after(() => void delete process.env.AVG_CONSENT_ENFORCED);
  const get = Headers.prototype.get;
  t.mock.method(Headers.prototype, "get", function (this: Headers, name: string) {
    return name === "x-cs-pathname" ? "/chef/privacy" : get.call(this, name);
  });
  const privacy = await chefScreen(<p>Pagina</p>, "/chef/privacy");
  assert.ok(privacy.includes("Akkoord en doorgaan"));
  assert.ok(!privacy.includes(ASSISTANT));
});

test("client onboarding: the assistant's button stands above the send button", async () => {
  const at = await phone(
    await show(
      <>
        <ClientOnboarding {...wizard} />
        <AssistantWidget />
      </>,
      "/client/onboarding",
    ),
  );
  const send = at("Verstuur onboarding");
  assert.deepEqual([send.bottom, send.padding], [0, SAFE_AREA]);
  assert.ok(at(ASSISTANT).bottom >= ACTION_BAR + SAFE_AREA);
});

test("the assistant's button is there only when a question can be answered", async (t) => {
  const open = async () => (await chefScreen(<p>Pagina</p>, "/chef")).includes(ASSISTANT);
  await chefLogin();
  assert.equal(await open(), false, "switched off");

  assistantOn(t, { AI_DAILY_BUDGET: 1 });
  assert.equal(await open(), true);

  Object.assign(env, { OPENAI_API_KEY: undefined });
  assert.equal(await open(), false, "no key");
  Object.assign(env, { OPENAI_API_KEY: "sk-test" });

  const secret = env.AI_CONFIRM_SECRET;
  Object.assign(env, { AI_CONFIRM_SECRET: undefined });
  assert.equal(await open(), false, "no secret to confirm with");
  Object.assign(env, { AI_CONFIRM_SECRET: secret });

  await recordAiUsage({ model: "test", promptTokens: 1_000_000, completionTokens: 0, now: new Date() });
  assert.equal(await open(), false, "the budget of today is used up");
  await db.delete(businessSettings);
  assert.equal(await open(), true);

  for (let i = 0; i < 3; i++) await recordAiFailure();
  assert.equal(await open(), false, "the provider keeps failing");
  await db.delete(businessSettings);
  assert.equal(await open(), true);
});

test("the 'Meer' menu is a dialog with a name, a close button and a list that scrolls", async () => {
  await chefLogin();
  const html = await chefScreen(<p>Pagina</p>, "/chef");
  const menu = html.match(/<dialog[^>]*>.*<\/dialog>/s)![0];
  const [, name] = menu.match(/^<dialog[^>]*aria-labelledby="([^"]+)"/)!;
  assert.match(menu, new RegExp(`id="${name}"[^>]*>Meer<`));
  assert.doesNotMatch(menu.match(/^<dialog[^>]*>/)![0], /\sopen/);
  // The first thing that takes the focus is the close button, outside the part that scrolls.
  const [top, list] = menu.split(/<div class="[^"]*overflow-y-auto[^"]*">/);
  assert.match(top!, /<button[^>]*>Sluiten/);
  assert.match(top!, /max-h-\[\d+dvh\]/);
  assert.equal(list!.match(/<a /g)!.length, 11);
});

const CALL = `href="tel:${site.phone}"`;

test("under every page of the chef stands the number of the office, and the way out is as high as a thumb", async (t) => {
  await chefLogin();
  const dutch = await chefScreen(<p>Pagina</p>, "/chef/hours");
  assert.equal(dutch.split(CALL).length - 1, 1);
  assert.match(words(dutch), /Pagina Vragen of haast\? Bel \+31/);
  assert.match(dutch, /<button type="submit" class="[^"]*min-h-11[^"]*">← (<!-- -->)?Uitloggen/);

  Object.assign(env, { I18N_ENABLED: "true" });
  t.after(() => void Object.assign(env, { I18N_ENABLED: undefined }));
  cookieJar.set("cs_locale", "en");
  const english = words(await chefScreen(<p>Pagina</p>, "/chef/hours"));
  assert.match(english, /Pagina Questions, or in a hurry\? Call \+31/);
  assert.match(english, /← Log out/);
});

test("a page that fails or loads says so in the language of the chef, without the text of the failure", async (t) => {
  const error = Object.assign(new Error('select "iban" failed for Jansen'), { digest: "2811093547" });
  const failed = (locale: "nl" | "en", path: string) =>
    show(<LocaleProvider locale={locale}><ChefError error={error} reset={() => {}} /></LocaleProvider>, path);
  const dutch = await failed("nl", "/chef/hours");
  assert.match(words(dutch), /Er ging iets mis aan onze kant .*Probeer opnieuw .*Bel \+31 .*Meldcode voor kantoor: 2811093547/);
  assert.ok(dutch.includes('href="/chef"') && dutch.includes(CALL));
  assert.doesNotMatch(dutch, /iban|Jansen/);
  assert.match(words(await failed("en", "/chef/hours")), /Something went wrong on our side .*Call \+31/);

  assert.match(await show(await ChefLoading()), /role="status".*Even geduld/s);
  Object.assign(env, { I18N_ENABLED: "true" });
  t.after(() => void Object.assign(env, { I18N_ENABLED: undefined }));
  cookieJar.set("cs_locale", "en");
  assert.match(words(await show(await ChefLoading())), /One moment/);
});

test("every field and button of the chef's pages is as high as a thumb", async () => {
  const { user, chef } = await chefLogin();
  await db.insert(chefDocuments).values({ chefId: chef.id, uploadedBy: user.id, type: "certificate", filename: "a.pdf", r2Key: "a" });
  const now = Date.now();
  const running = await makeJob({ shift: { location: "Achterom 2", city: "Utrecht", startsAt: new Date(now - 3600_000) }, placement: { chefId: chef.id, chefReturnSignal: true } });
  const worked = await makeJob({ shift: { startsAt: new Date(now - 48 * 3600_000) }, placement: { chefId: chef.id, status: "completed" } });
  const hours = { placementId: worked.placement.id, shiftId: worked.shift.id, chefId: chef.id, clientId: worked.client.id };
  await makeHours({ ...hours, status: "submitted" });
  await makeHours({ placementId: running.placement.id, shiftId: running.shift.id, chefId: chef.id, clientId: running.client.id, status: "draft" });
  await makeChef();

  const query = { searchParams: Promise.resolve({}) };
  const params = (placementId: string) => ({ params: Promise.resolve({ placementId }), ...query });
  const pages: Record<string, ReactNode> = {
    home: await ChefHomePage(query),
    shift: await ChefShiftDetailPage(params(worked.placement.id)),
    hours: await ChefHoursPage(),
    "one row of hours": await ChefHoursFormPage(params(worked.placement.id)),
    papers: await DocumentenPage(query),
    claims: await DeclaratiesPage(query),
    calendar: await ChefCalendarPage(),
  };
  // Two blocks that other pages use too: the questions at the foot, and the address to copy.
  const shared = /marker:hidden|id="ics-url"|Kopieer/;
  for (const [name, page] of Object.entries(pages)) {
    const html = await show(page, "/chef/x");
    const parts = [...html.matchAll(/<(button|select|textarea|summary|input|a)\b([^>]*)>([^<]*)/g)]
      .filter(([, tag, rest]) => tag !== "a" || /rounded-full/.test(rest!))
      .filter(([all, , rest]) => !/type="(hidden|radio)"/.test(rest!) && !shared.test(all));
    assert.ok(parts.length > 0, name);
    for (const [all, , rest] of parts) assert.match(rest!, /class="[^"]*\b(min-h-11|h-11)\b/, `${name}: ${all}`);
    for (const [label] of html.matchAll(/<label[^>]*>(?=<input type="radio")/g)) assert.match(label, /min-h-11/, name);
    // A grid without columns of its own is as wide as the longest name in it, and here names are not broken off.
    if (name !== "home") continue;
    for (const [, grid] of html.matchAll(/class="((?:[^" ]+ )*grid(?: [^"]*)?)"/g)) assert.match(grid!, /(^| )grid-cols-/);
  }
});
