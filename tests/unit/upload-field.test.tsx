/** The field for a file: the form waits until the file is there, and a failed one is not lost without a word. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { getDict } from "@/lib/i18n/get-dict";
import type { Locale } from "@/lib/i18n/locales";

import { stubModule } from "../_support/preload";

// No browser here: the field is called by hand, with what it remembers in this file.
let kept: unknown[] = [];
let at = 0;
stubModule("react", {
  ...React,
  useState: (start: unknown) => {
    const i = at++;
    if (!(i in kept)) kept[i] = start;
    return [kept[i], (next: unknown) => void (kept[i] = next)];
  },
  useRef: (start: unknown) => {
    const i = at++;
    if (!(i in kept)) kept[i] = { current: start };
    return kept[i];
  },
});
let locale: Locale = "nl";
stubModule("@/lib/i18n/LocaleProvider", { useT: () => getDict(locale) });

/** The connection to the file storage: a test decides when and how it ends. */
class Sending {
  static all: Sending[] = [];
  upload: { onprogress?: (e: object) => void } = {};
  status = 0;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  constructor() {
    Sending.all.push(this);
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {
    this.onabort?.();
  }
  arrive(status = 200) {
    this.status = status;
    this.onload!();
  }
}
Object.assign(globalThis, { XMLHttpRequest: Sending });

const settle = () => new Promise((done) => setImmediate(done));
const file = (name: string, type = "image/jpeg", size = 1000) => ({ name, type, size });

let uploaded: string[];
let cleared: number;
let asked: string[];
beforeEach(() => {
  kept = [];
  locale = "nl";
  uploaded = [];
  asked = [];
  cleared = 0;
  Sending.all = [];
});

/** The field on the screen. `optional` is how a receipt uses it: a claim can also go without. */
async function field({ optional }: { optional: boolean }) {
  const { FileUploader } = await import("@/components/forms/FileUploader");
  const input = { value: "", holdsUp: "", setCustomValidity: (why: string) => void (input.holdsUp = why) };
  type Node = { type?: unknown; props: Record<string, unknown> & { children?: unknown } };
  const draw = () => {
    at = 0;
    return FileUploader({
      requestUpload: async ({ filename }) => {
        asked.push(filename);
        return { ok: true, uploadUrl: "https://storage.test.invalid/x", documentId: `id of ${filename}` };
      },
      onUploaded: (id) => uploaded.push(id),
      onCleared: optional ? () => void cleared++ : undefined,
    }) as unknown as Node;
  };
  const search = (type: string, node: unknown): Node | undefined => {
    if (Array.isArray(node)) return node.map((one) => search(type, one)).find(Boolean);
    const element = node as Node | null;
    if (!element?.props) return undefined;
    return element.type === type ? element : search(type, element.props.children);
  };
  const find = (type: string) => search(type, draw());
  (find("input")!.props.ref as { current: unknown }).current = input;
  return {
    input,
    text: () => renderToStaticMarkup(draw() as never),
    isOff: () => find("input")!.props.disabled === true,
    pick: async (one: ReturnType<typeof file> | null) => {
      input.value = one?.name ?? "";
      (find("input")!.props.onChange as (e: object) => void)({ target: { files: one ? [one] : [] } });
      await settle();
    },
    press: async () => {
      (find("button")!.props.onClick as () => void)();
      await settle();
    },
    hasButton: () => Boolean(find("button")),
  };
}

test("a form cannot be sent while the file is on its way, and can when it has arrived", async () => {
  const it = await field({ optional: true });
  await it.pick(file("bon.jpg"));
  assert.match(it.input.holdsUp, /Wacht tot het bestand verstuurd is/);
  // A field that is off is not checked by the browser.
  assert.equal(it.isOff(), false);
  Sending.all[0]!.upload.onprogress!({ lengthComputable: true, loaded: 40, total: 100 });
  assert.match(it.text(), /role="status".*40%/);
  assert.deepEqual(uploaded, []);

  Sending.all[0]!.arrive();
  await settle();
  assert.equal(it.input.holdsUp, "");
  assert.deepEqual(uploaded, ["id of bon.jpg"]);
  assert.match(it.text(), /✓ (<!-- -->)?bon\.jpg/);
});

test("after a failure the chef chooses the file again, or goes on without it", async () => {
  for (const fail of [() => Sending.all.at(-1)!.arrive(500), () => Sending.all.at(-1)!.onerror!()]) {
    const it = await field({ optional: true });
    await it.pick(file("bon.jpg"));
    fail();
    await settle();
    assert.equal(it.input.holdsUp, "Het bestand is niet aangekomen. Kies het bestand opnieuw, of verstuur zonder bestand.");
    assert.match(it.text(), /role="alert"[^>]*>Het bestand is niet aangekomen/);
    // The same file can be chosen again.
    assert.equal(it.input.value, "");

    await it.press();
    assert.equal(it.input.holdsUp, "");
    assert.doesNotMatch(it.text(), /niet aangekomen/);
    assert.deepEqual(uploaded, []);
    kept = [];
  }
});

test("a file that never arrives does not lock the form: the chef goes on without it", async () => {
  const it = await field({ optional: true });
  await it.pick(file("bon.jpg"));
  assert.match(it.text(), /Verder zonder bestand/);
  await it.press();
  assert.equal(it.input.holdsUp, "");
  assert.equal(it.hasButton(), false);
  // Also when the storage still answers after that.
  Sending.all[0]!.arrive();
  await settle();
  assert.deepEqual(uploaded, []);
  assert.doesNotMatch(it.text(), /bon\.jpg|niet aangekomen/);
});

test("another file takes the place of the first, also when the first comes in later", async () => {
  const it = await field({ optional: true });
  await it.pick(file("eerste.jpg"));
  await it.pick(file("tweede.jpg"));
  const [first, second] = Sending.all;
  first!.arrive();
  await settle();
  assert.deepEqual(uploaded, []);
  assert.match(it.input.holdsUp, /Wacht/);
  second!.arrive();
  await settle();
  assert.deepEqual(uploaded, ["id of tweede.jpg"]);

  // The old one no longer goes along once another file is chosen or it is taken away.
  const before = cleared;
  await it.press();
  assert.equal(cleared, before + 1);
  assert.equal(it.input.value, "");
  assert.equal(it.hasButton(), false);
});

test("a file that is refused says why before anything is sent, in the language of the reader", async () => {
  const it = await field({ optional: true });
  await it.pick(file("cv.docx", "application/msword"));
  assert.match(it.text(), /Dit soort bestand kan niet/);
  locale = "en";
  await it.pick(file("scan.pdf", "application/pdf", 12 * 1024 * 1024));
  assert.match(it.text(), /too big \(12 MB\)\. It can be at most 10 MB/);
  assert.match(it.text(), /At most 10 MB\. A PDF or a photo/);
  assert.deepEqual(asked, []);
});

test("where a file is not optional a failure does not lock the form around it", async () => {
  const it = await field({ optional: false });
  await it.pick(file("id.jpg"));
  Sending.all[0]!.arrive(500);
  await settle();
  assert.equal(it.input.holdsUp, "");
  assert.match(it.text(), /Het bestand is niet aangekomen\. Kies het opnieuw/);
  assert.equal(it.hasButton(), false);
});

test("without file storage the chef reads what to do", async () => {
  const { FileUploader } = await import("@/components/forms/FileUploader");
  at = 0;
  const html = renderToStaticMarkup(FileUploader({ disabled: true, requestUpload: async () => ({ ok: false, error: "" }) }));
  assert.match(html, /Een bestand versturen kan nu niet\. Bel of mail kantoor/);
  assert.doesNotMatch(html, /R2/);
});
