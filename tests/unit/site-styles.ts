/**
 * The text of a rendered page as a visitor sees it on a phone: with the size, the colour and
 * the background that the real style sheet gives it.
 *
 * Reads the class names through Tailwind and `globals.css`, so a page style that wins from a
 * class on the element itself is seen too. Left out: anything under hover, focus or a wider
 * screen, the choices in a list, which the phone draws itself, and text on top of a photo,
 * where the background is not one colour.
 */
import { readFileSync } from "node:fs";

import postcss, { type Declaration } from "postcss";
import tailwind from "tailwindcss";

import config from "../../tailwind.config";

/** Red, green and blue up to 255, and how much covers what is behind it. */
type Colour = [number, number, number, number];
type Property = "color" | "background-color" | "font-size";
type Part = { tag?: string; classes: string[]; child: boolean };
type Rule = { parts: Part[]; weight: number; property: Property; value: string };
type Box = {
  tag: string;
  classes: string[];
  color: Colour;
  background: Colour;
  size: number;
  onPhoto: boolean;
};
type Page = { path: string; html: string };
export type SeenText = { path: string; words: string; size: number; contrast: number };

const VOID = /^(area|br|col|hr|img|input|link|meta|path|source|track|wbr)$/;
const PROPERTIES = ["color", "background-color", "font-size"];

/** `null` for a selector that says something about a state, an attribute or a neighbour. */
function parseSelector(selector: string): Part[] | null {
  const steps = selector.trim().replace(/\s*>\s*/g, " >").split(/(?<!\\)\s+/);
  const parts = steps.map((step) => {
    const child = step.startsWith(">");
    const match = /^([a-z][a-z0-9]*)?((?:\.(?:\\.|[\w-])+)*)$/.exec(child ? step.slice(1) : step);
    if (!match || !match[0]) return null;
    const classes = [...match[2]!.matchAll(/\.((?:\\.|[\w-])+)/g)].map((m) => m[1]!.replace(/\\/g, ""));
    return { tag: match[1], classes, child };
  });
  return parts.every((part) => part !== null) ? parts : null;
}

function matches(parts: Part[], path: Box[]): boolean {
  const last = parts.at(-1);
  if (!last) return true;
  const fits = (element: Box | undefined) =>
    !!element &&
    (!last.tag || last.tag === element.tag) &&
    last.classes.every((name) => element.classes.includes(name));
  if (!fits(path.at(-1))) return false;
  const rest = parts.slice(0, -1);
  if (!rest.length) return true;
  const above = path.slice(0, -1);
  if (last.child) return matches(rest, above);
  return above.some((_, i) => matches(rest, above.slice(0, i + 1)));
}

async function rulesFor(html: string): Promise<Rule[]> {
  const plugin = tailwind({ ...config, content: [{ raw: html, extension: "html" }] });
  const css = await postcss([plugin]).process(readFileSync("src/app/globals.css", "utf8"), {
    from: undefined,
  });
  const rules: Rule[] = [];
  css.root.each((node) => {
    // Everything in an @media is for a wider screen.
    if (node.type !== "rule") return;
    for (const selector of node.selectors) {
      const parts = parseSelector(selector);
      if (!parts) continue;
      const classes = parts.reduce((sum, part) => sum + part.classes.length, 0);
      const tags = parts.filter((part) => part.tag).length;
      node.each((child) => {
        const { prop, value, important } = child as Declaration;
        if (child.type !== "decl" || !PROPERTIES.includes(prop) || value === "inherit") return;
        const weight = (important ? 1e6 : 0) + classes * 1e3 + tags;
        rules.push({ parts, weight, property: prop as Property, value });
      });
    }
  });
  // With the same weight the later rule wins.
  return rules.map((rule, i) => ({ ...rule, weight: rule.weight + i / 1e5 }));
}

function parseColour(value: string): Colour {
  if (value === "transparent") return [0, 0, 0, 0];
  const hex = /^#([\da-f]{6})$/i.exec(value)?.[1];
  if (hex) return [...[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)), 1] as Colour;
  const match = /^rgb\((\d+) (\d+) (\d+) \/ (?:([\d.]+)|var\()/.exec(value);
  if (!match) throw new Error(`Unknown colour: ${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 1)];
}
function parseSize(value: string, parent: number): number {
  const amount = parseFloat(value);
  if (value.endsWith("rem")) return amount * 16;
  if (value.endsWith("%")) return (amount / 100) * parent;
  return value.endsWith("px") ? amount : amount * parent;
}
const over = (top: Colour, under: Colour): Colour =>
  [...[0, 1, 2].map((i) => under[i]! + (top[i]! - under[i]!) * top[3]), 1] as Colour;

/** Contrast between two solid colours, by the WCAG formula. */
export function contrast(a: number[], b: number[]): number {
  const light = (rgb: number[]) => {
    const [r, g, bl] = rgb.map((c) =>
      c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

export async function seenText(pages: Page[]): Promise<SeenText[]> {
  // Tailwind reads the class names as they stand in the code: `[&_p]:…`.
  const plain = pages.map(({ path, html }) => ({ path, html: html.replace(/&amp;/g, "&") }));
  const rules = await rulesFor(plain.map(({ html }) => html).join("\n"));
  return plain.flatMap((page) => readPage(page, rules));
}

function readPage(page: Page, rules: Rule[]): SeenText[] {
  const root: Box = {
    tag: "html",
    classes: [],
    color: [0, 0, 0, 1],
    background: [255, 255, 255, 1],
    size: 16,
    onPhoto: false,
  };
  const stack = [root];
  const seen: SeenText[] = [];
  const visible = page.html.replace(/<(script|style|svg|head|option)\b.*?<\/\1>/gs, "");
  for (const [, close, tag, attributes, words] of visible.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/g)) {
    if (words !== undefined) {
      const { color, background, size, onPhoto } = stack.at(-1)!;
      if (!words.trim() || onPhoto) continue;
      seen.push({ path: page.path, words, size, contrast: contrast(over(color, background), background) });
    } else if (close) {
      stack.pop();
    } else if (tag !== "html") {
      const parent = stack.at(-1)!;
      const classes = (/ class="([^"]*)"/.exec(attributes!)?.[1] ?? "").split(/\s+/);
      // The veil that makes a photo dark: what stands next to it stands on the photo.
      if (classes.some((name) => name.startsWith("bg-gradient-to-"))) parent.onPhoto = true;
      if (VOID.test(tag!)) continue;
      const element: Box = { ...parent, tag: tag!, classes };
      stack.push(element);
      const winner = (property: Property) =>
        rules
          .filter((rule) => rule.property === property && matches(rule.parts, stack))
          .sort((a, b) => b.weight - a.weight)[0]?.value;
      const [color, background, size] = [winner("color"), winner("background-color"), winner("font-size")];
      if (color) element.color = parseColour(color);
      if (background) element.background = over(parseColour(background), parent.background);
      if (size) element.size = parseSize(size, parent.size);
    }
  }
  return seen;
}
