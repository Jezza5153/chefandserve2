/** The frame around every office page: the menu, the bar on a phone, the bell, and what they ask the database. */
import assert from "node:assert/strict";
import { test } from "node:test";

import postcss from "postcss";
import type { ReactNode } from "react";
import tailwind from "tailwindcss";

import { newPageView } from "./_request-cache";

import AdminLayout from "@/app/(admin)/layout";
import { NotificationsPage } from "@/components/NotificationsPage";
import { env } from "@/lib/env";
import { createNotification, listRecent } from "@/lib/integrations";
import { requirePermission } from "@/lib/permissions";

import tailwindConfig from "../../tailwind.config";
import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";
import { show, words } from "./_chef-portal";

useDatabase();

const screen = async (path = "/admin/planning", page: ReactNode = <p>Pagina</p>) => {
  newPageView();
  return show(await AdminLayout({ children: page }), path);
};
/** The part of the screen with this name: "Menu" (first the sidebar) or "Snelmenu" (the bar on a phone). */
const part = (html: string, name: string) =>
  html.slice(html.indexOf(`<nav aria-label="${name}"`)).match(/^<nav.*?<\/nav>/s)![0];
const links = (html: string) =>
  [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs)].map((m) => ({ href: m[1]!, text: words(m[2]!).trim() }));
const labels = (html: string) => links(html).map((link) => link.text);
const groups = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-expanded="(true|false)"[^>]*>(.*?)<\/button>/gs)].map((m) => ({
    open: m[1] === "true",
    text: words(m[2]!).trim(),
  }));

/** Switch the office assistant on. */
function assistantOn(t: { after: (fn: () => void) => void }) {
  const before = { ...env };
  Object.assign(env, { AI_ENABLED: "true", OPENAI_API_KEY: "sk-test" });
  t.after(() => {
    for (const key of Object.keys(env)) delete (env as Record<string, unknown>)[key];
    Object.assign(env, before);
  });
}
const ASSISTANT = 'aria-label="Assistent openen"';

test("the owner sees the seven groups, with the pages that were hard to find", async () => {
  await signIn({ role: "owner" });
  const owner = part(await screen(), "Menu");
  assert.deepEqual(
    groups(owner).map((group) => group.text.replace(" (hier ben je nu)", "")),
    ["Vandaag", "Planning", "Mensen", "Uren & geld", "Berichten", "Inzicht", "Instellingen"],
  );
  for (const page of ["Payroll", "Zzp-facturen", "Vakantie & declaraties", "Vaste diensten", "Planbord", "Spoed", "Bedrijfsgegevens", "Wachtwoord wijzigen"]) {
    assert.ok(labels(owner).includes(page), page);
  }
});

test("a planner is not sent to pages that close the door", async () => {
  await signIn({ role: "planner" });
  const html = await screen();
  assert.deepEqual(labels(part(html, "Menu")), [
    "Spoed",
    "Planning", "Rooster", "Planbord", "Diensten", "Vaste diensten",
    "Chefs", "Documenten te controleren",
    "Vakantie & declaraties",
    "Inbox", "Meldingen", "Groepsbericht", "Prikbord",
    "Herinneringen", "Formulieren", "Mijn instellingen", "Inloggen met 2FA", "Wachtwoord wijzigen",
  ]);
  assert.ok(html.includes("/admin/notifications"), "a planner has a bell too");
});

test("a right that is given or taken away changes the menu", async () => {
  await signIn({ role: "boekhouding", grants: ["invoices.read", "notifications.read"] });
  const html = await screen("/admin/business/invoices");
  assert.deepEqual(labels(part(html, "Menu")), ["Facturen", "Meldingen", "Wachtwoord wijzigen"]);
  assert.deepEqual(labels(part(html, "Snelmenu")), ["Facturen", "Meldingen"]);
});

test("the technical pages are there for the administrator", async () => {
  await signIn({ role: "super_admin" });
  assert.equal(groups(part(await screen("/admin/system"), "Menu")).at(-1)!.text, "Systeem (hier ben je nu)");
});

test("a new colleague who is still setting up the account sees no pages, and can log out", async () => {
  const user = await signIn({ role: "owner" });
  await createNotification({ userId: user.id, type: "test", title: "Welkom" });
  const session = login.session as { user: Record<string, unknown> };
  const empty = async () => {
    const html = await screen("/admin/account/setup/password");
    assert.ok(!html.includes('<nav aria-label="Menu"'));
    assert.deepEqual(labels(part(html, "Snelmenu")), []);
    assert.ok(!html.includes("/admin/notifications"), "no bell");
    assert.match(html, /Uitloggen/);
  };
  session.user.hasPassword = false;
  await empty();
  Object.assign(session.user, { hasPassword: true, totpEnabled: false });
  await empty();

  // An administrator who looks along may open the pages, whatever the other person still has to do.
  session.user.impersonator = { id: "1", name: "Beheer" };
  assert.ok(labels(part(await screen(), "Menu")).includes("Planning"));
});

test("somebody without any right sees an empty menu", async () => {
  await signIn();
  assert.ok(!(await screen("/admin")).includes('<nav aria-label="Menu"'));
});

test("the current page and its group are marked, in the sidebar and in the bar", async () => {
  await signIn({ role: "owner" });
  const marked = (html: string) =>
    [...html.matchAll(/<a [^>]*aria-current="(\w+)"[^>]*>(.*?)<\/a>/gs)].map((m) => `${words(m[2]!).trim()}: ${m[1]}`);

  const list = await screen("/admin/business/hours");
  assert.deepEqual(marked(part(list, "Menu")), ["Uren: page"]);
  assert.deepEqual(marked(part(list, "Snelmenu")), ["Uren: page"]);
  assert.deepEqual(groups(part(list, "Menu")).filter((group) => group.text.includes("hier")).map((group) => group.text), [
    "Uren & geld (hier ben je nu)",
  ]);

  const detail = await screen("/admin/business/hours/123");
  assert.deepEqual(marked(part(detail, "Menu")), ["Uren: true"]);
});

test("a group stays closed until somebody opens it again", async () => {
  await signIn({ role: "owner" });
  assert.ok(groups(part(await screen(), "Menu")).every((group) => group.open), "at first everything is open");

  cookieJar.set("cs_menu_closed", "inzicht.geld");
  const menu = part(await screen("/admin/business/payroll"), "Menu");
  assert.deepEqual(groups(menu).filter((group) => !group.open).map((group) => group.text), [
    "Uren & geld (hier ben je nu)",
    "Inzicht",
  ]);
  assert.ok(!labels(menu).includes("Payroll"));
  assert.ok(labels(menu).includes("Berichten"));
});

test("the bar on a phone has four pages and 'Meer', which opens the full menu", async () => {
  await signIn({ role: "owner" });
  const html = await screen();
  const bar = part(html, "Snelmenu");
  assert.deepEqual(labels(bar), ["Vandaag", "Planning", "Uren", "Berichten"]);
  assert.match(bar, /<button[^>]*aria-haspopup="dialog"[^>]*>.*Meer<\/button>/);

  const sheet = html.match(/<dialog[^>]*>.*<\/dialog>/s)![0];
  const [, name] = sheet.match(/^<dialog[^>]*aria-labelledby="([^"]+)"/)!;
  assert.match(sheet, new RegExp(`id="${name}"[^>]*>Menu<`));
  assert.deepEqual(labels(sheet), labels(part(html, "Menu")), "the same menu as the sidebar");
  assert.match(sheet, /Uitloggen/);
  // The first thing that takes the focus is the close button, outside the part that scrolls.
  assert.match(sheet.slice(0, sheet.search(/overflow-y-auto/)), /<button[^>]*>Sluiten/);
  // Not inside the bar: that is hidden on a wide screen, and an open sheet would vanish with it.
  assert.ok(!bar.includes("<dialog"));
});

/* ---------- on the screen of a phone ----------------------------------- */

const SAFE_AREA = 34; // The strip at the bottom of an iPhone without a home button.

/** What Tailwind makes of the classes on a page, on a phone. Rules for wider screens are left out. */
async function phoneStyles(html: string) {
  const { root } = await postcss([tailwind({ ...tailwindConfig, content: [{ raw: html }] })]).process(
    "@tailwind utilities",
    { from: undefined },
  );
  const rules = new Map<string, Record<string, string>>();
  root.each((node) => {
    if (node.type !== "rule") return;
    const name = node.selector.replace(/\\2c /g, ",").replace(/\\/g, "").slice(1);
    const found = rules.get(name) ?? {};
    node.walkDecls((d) => void (found[d.prop] = d.value));
    rules.set(name, found);
  });
  const style = (classes: string): Record<string, string> =>
    Object.assign({}, ...[...rules].filter(([name]) => classes.split(/\s+/).includes(name)).map(([, found]) => found));
  const page = style(html.match(/class="([^"]*\[--bottom-nav[^"]*)"/)![1]!);
  const pixels = (value: string, own: Record<string, string> = {}): number => {
    const plain = value
      .replace(/env\(safe-area-inset-bottom\)/g, `${SAFE_AREA}px`)
      .replace(/var\((--[\w-]+)(?:,[^()]*)?\)/g, (_, name) => `(${own[name] ?? page[name]})`)
      .replace(/env\(safe-area-inset-bottom\)/g, `${SAFE_AREA}px`)
      .replace(/calc/g, "")
      .replace(/([\d.]+)rem/g, (_, n) => String(Number(n) * 16))
      .replace(/px/g, "");
    assert.match(plain, /^[\d.+\-*/() ]+$/, `cannot read ${value}`);
    return Number(new Function(`return ${plain}`)());
  };
  return { style, pixels };
}

test("the end of a page and the assistant's button stand above the bar", async (t) => {
  await signIn({ role: "owner" });
  const measure = async () => {
    const html = await screen("/admin/planning", <p>Onderaan</p>);
    const { style, pixels } = await phoneStyles(html);
    const classesBefore = (text: string) =>
      [...html.slice(0, html.indexOf(text)).matchAll(/class="([^"]*)"/g)].map((m) => m[1]!);
    const bar = style(part(html, "Snelmenu").match(/class="([^"]*)"/)![1]!);
    const tab = style(part(html, "Snelmenu").match(/<a class="([^"]*)"/)![1]!);
    const button = style(classesBefore(ASSISTANT).findLast((classes) => classes.startsWith("fixed "))!);
    return {
      bar: pixels(bar["border-top-width"]!) + pixels(tab["min-height"]!) + pixels(bar["padding-bottom"]!),
      space: pixels(style(classesBefore("Onderaan").at(-1)!)["padding-bottom"]!),
      button: html.includes(ASSISTANT) ? pixels(button.bottom!, button) : null,
    };
  };
  const without = await measure();
  assert.equal(without.button, null);
  assert.ok(without.space > without.bar, JSON.stringify(without));

  assistantOn(t);
  const withButton = await measure();
  assert.ok(withButton.button! > withButton.bar, JSON.stringify(withButton));
  assert.ok(withButton.space > withButton.button! + 56, "the last line can be scrolled above the button");
});

test("everything in the frame can be read and hit with a thumb", async () => {
  const user = await signIn({ role: "super_admin" });
  await createNotification({ userId: user.id, type: "test", title: "Nieuwe uren", body: "Van een chef", actionUrl: "/admin/business/hours" });
  const nothing = () => undefined;
  const html = await screen(
    "/admin/notifications",
    <NotificationsPage rows={await listRecent(user.id)} unreadCount={1} markReadAction={nothing} markAllReadAction={nothing} />,
  );
  const { style, pixels } = await phoneStyles(html);
  const light = (color: string) => {
    const [r, g, b] = color.match(/\d+/g)!.map((n) => (Number(n) / 255 <= 0.03928 ? Number(n) / 3294.6 : ((Number(n) / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const faults: string[] = [];
  for (const [tag, name, classes] of html.matchAll(/<(\w+) (?:[^>]*? )?class="([^"]*)"[^>]*>/g)) {
    // The layout enlarges this button from outside, because the portals share it.
    const text = words(html.slice(html.indexOf(tag!)).slice(0, 400)).trim().slice(0, 30);
    const own = style(classes!);
    if (text.startsWith("← Uitloggen")) continue;
    if (own["font-size"] && pixels(own["font-size"]) < 12) faults.push(`${own["font-size"]}: ${text}`);
    if (own.color) {
      const [a, b] = [light(own.color), light(own["background-color"] ?? "rgb(255 255 255)")];
      const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (contrast < 4.5) faults.push(`contrast ${contrast.toFixed(1)}: ${text}`);
    }
    if (/^(button|input)$/.test(name!) || (name === "a" && /(^|\s)(inline-)?flex(\s|$)/.test(classes!))) {
      const height = pixels(own["min-height"] ?? own.height ?? "0px");
      if (height < 44) faults.push(`${height} high: <${name}> ${text}`);
    }
  }
  assert.deepEqual(faults, []);
});

test("a notification opens by its text; its button only marks it as read, and says so", async () => {
  const user = await signIn({ role: "owner" });
  await createNotification({ userId: user.id, type: "test", title: "Nieuwe uren", actionUrl: "/admin/business/hours" });
  const nothing = () => undefined;
  const html = await show(
    <NotificationsPage rows={await listRecent(user.id)} unreadCount={1} markReadAction={nothing} markAllReadAction={nothing} />,
  );
  assert.match(links(html).find((link) => link.href === "/admin/business/hours")!.text, /^Nieuwe uren/);
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map((m) => m[1]);
  assert.deepEqual(buttons, ["Markeer alles gelezen", "Gelezen"]);
});

/* ---------- the database ------------------------------------------------ */

/** Everything asked for one page view, and what was asked before the first answer came. */
async function questions(run: () => Promise<unknown>) {
  const asked: string[] = [];
  let atOnce = 0;
  let answered = false;
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    asked.push((JSON.parse(String(init?.body)) as { query: string }).query);
    if (!answered) atOnce++;
    const answer = await real(input, init);
    answered = true;
    return answer;
  };
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
  return { asked, first: asked.slice(0, atOnce) };
}

test("a page view asks once for the rights and once for the bell, at the same time", async (t) => {
  const user = await signIn({ role: "owner" });
  for (const title of ["Een", "Twee"]) await createNotification({ userId: user.id, type: "test", title });

  let html = "";
  // The page checks its own right, next to the layout.
  const open = () =>
    questions(async () => {
      [html] = await Promise.all([screen(), requirePermission("planning", "read")]);
    });
  const { asked, first } = await open();
  assert.equal(new Set(asked).size, asked.length, "nothing is asked twice");
  assert.equal(asked.length, 3, "rights of the role, rights of the person, unread notifications");
  assert.ok(first.some((query) => query.includes('from "notifications"')) && first.some((query) => query.includes("role_permissions")));

  assert.equal(html.match(/2 ongelezen/g)!.length, 1, "one bell");

  assistantOn(t);
  const withAssistant = await open();
  assert.ok(html.includes(ASSISTANT));
  assert.ok(withAssistant.first.length > first.length, "the assistant is asked about in the same go");
  assert.equal(withAssistant.asked.filter((query) => /"notifications"|_permissions/.test(query)).length, 3);
});

test("the administrator holds every right without a question about it", async () => {
  await signIn({ role: "super_admin", grants: [] });
  const { asked } = await questions(() => screen());
  assert.equal(asked.length, 1);
});
