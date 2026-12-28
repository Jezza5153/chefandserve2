/** A drawer of the dashboard closes off the page behind it, and the chat stays within reach. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AssistantWidget } from "@/components/ai/AssistantWidget";
import { closeOff, DrawerShell } from "@/components/dashboard/drawer/DrawerShell";

/** As much of an element as is needed: there is no browser here. */
class Part {
  parentElement: Part | null = null;
  children: Part[];
  marks: Set<string>;
  constructor(readonly tagName: string, marks: string[] = [], ...children: Part[]) {
    this.marks = new Set(marks);
    this.children = children;
    for (const child of children) child.parentElement = this;
  }
  matches = (selector: string) =>
    selector.split(", ").some((s) => (s.startsWith("[") ? this.marks.has(s.slice(1, -1)) : s.toUpperCase() === this.tagName));
  querySelector = (selector: string): Part | null =>
    this.children.find((child) => child.matches(selector)) ?? this.children.map((child) => child.querySelector(selector)).find(Boolean) ?? null;
  hasAttribute = (name: string) => this.marks.has(name);
  setAttribute = (name: string) => void this.marks.add(name);
  removeAttribute = (name: string) => void this.marks.delete(name);
}
const element = (part: Part) => part as unknown as Element;

/** The office: header, page with the drawer in it, bar of a phone, and the chat, straight in the shell or one level down. */
function office(chat: Part) {
  const drawer = new Part("DIV", ["the drawer"]);
  const parts = {
    header: new Part("HEADER"),
    cards: new Part("SECTION"),
    bar: new Part("NAV"),
    old: new Part("DIV", ["inert"]),
    announcer: new Part("NEXT-ROUTE-ANNOUNCER"),
    drawer,
    chat,
  };
  const main = new Part("MAIN", [], parts.cards, drawer);
  new Part("HTML", [], new Part("BODY", [], new Part("DIV", [], parts.header, main, parts.bar, parts.old, chat), parts.announcer));
  const closed = () => Object.entries(parts).filter(([, part]) => part.hasAttribute("inert")).map(([name]) => name);
  return { drawer, main, closed };
}

test("the page behind a drawer is out of reach, the chat and the drawer are not, and closing undoes just that", () => {
  const { drawer, main, closed } = office(new Part("DIV", ["data-beside-dialog"]));
  const openUp = closeOff(element(drawer));
  assert.deepEqual(closed(), ["header", "cards", "bar", "old"]);
  assert.equal(main.hasAttribute("inert"), false);
  openUp();
  assert.deepEqual(closed(), ["old"]);
});

test("a chat that lies deeper in the page stays within reach, and what lies next to it does not", () => {
  const [chat, beside] = [new Part("DIV", ["data-beside-dialog"]), new Part("DIV")];
  const { drawer, closed } = office(new Part("DIV", [], beside, chat));
  closeOff(element(drawer));
  assert.ok(!closed().includes("chat"));
  assert.deepEqual([beside, chat].map((part) => part.hasAttribute("inert")), [true, false]);
});

test("the drawer is a dialog with a name that does not hide the chat, and the chat carries its mark", () => {
  const html = (node: ReactNode) => renderToStaticMarkup(<AppRouterContext.Provider value={{} as never}>{node}</AppRouterContext.Provider>);
  const drawer = html(<DrawerShell title="Open dienst" closeHref="/admin/business">Inhoud</DrawerShell>);
  assert.match(drawer, /^<div [^>]*role="dialog"[^>]*aria-label="Open dienst"/);
  assert.ok(!drawer.includes("aria-modal"));
  assert.match(html(<AssistantWidget />), /^<div data-beside-dialog/);
});
