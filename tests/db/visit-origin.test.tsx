/** From the first page of a visit to the request at the office: where the visitor came from goes along. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";

import { db } from "@/lib/db/client";
import { chefSubmissions, clientSubmissions, formFields, forms, formSections } from "@/lib/db/schema";
import { getPublishedForm } from "@/lib/domain/forms";

import { useDatabase } from "../_support/db";
import { stubModule } from "../_support/preload";
import { actionOf } from "./_chef-portal";

useDatabase();

// No browser here: the page and the form are called by hand, and the form keeps what it starts with.
let path = "/";
let sending: Promise<void> | undefined;
stubModule("react", {
  ...React,
  useEffect: (run: () => void) => void run(),
  useId: () => "id",
  useMemo: (make: () => unknown) => make(),
  useState: (start: unknown) => [typeof start === "function" ? start() : start, () => {}],
  useTransition: () => [false, (run: () => Promise<void>) => void (sending = run())],
});
stubModule("next/navigation", { usePathname: () => path });

/** The browser, with everything that keeps something on the device forbidden. */
function browser(t: { after: (fn: () => void) => void }, cameFrom: string, draw: () => unknown) {
  const names = ["window", "document", "localStorage", "sessionStorage", "indexedDB"] as const;
  const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  t.after(() => {
    for (const [name, old] of before) {
      if (old) Object.defineProperty(globalThis, name, old);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const forbidden = (what: string) => ({ configurable: true, get: () => assert.fail(what), set: () => assert.fail(what) });
  const page = Object.defineProperties({ referrer: cameFrom }, { cookie: forbidden("a cookie") });
  const location = { href: "" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location, document: page } });
  for (const name of names.slice(2)) Object.defineProperty(globalThis, name, forbidden(name));
  return {
    open: (address: string) => {
      location.href = `https://www.test.invalid${address}`;
      path = address.split("?")[0]!;
      draw();
    },
  };
}

test("a visit that starts at an advert and ends in a request: the office can see which page and advert", async (t) => {
  await db.insert(forms).values({ id: "f", slug: "client-request", title: "Aanvraag", status: "published" });
  await db.insert(formSections).values({ id: "s", formId: "f", title: "Deel" });
  await db.insert(formFields).values({ id: "v", formId: "f", sectionId: "s", key: "message", type: "text", label: "Bericht" });
  const form = (await getPublishedForm("client-request"))!;

  const { ChromeShell } = await import("@/components/ChromeShell");
  const { ClientRequestForm } = await import("@/app/horeca-personeel-aanvragen/ClientRequestForm");
  const { open } = browser(t, "https://www.google.nl/search?q=kok+voor+anna", () =>
    ChromeShell({ jsonLd: null, children: null }),
  );
  open("/chef-inhuren?utm_source=google&utm_campaign=hotels&utm_term=anna&gclid=Cj0abc");
  open("/our-offer");
  open("/horeca-personeel-aanvragen");

  const given = ClientRequestForm({ form }) as React.ReactElement<Record<string, unknown>>;
  const drawn = (given.type as (props: unknown) => React.ReactElement<{ onSubmit: (e: unknown) => void }>)(given.props);
  drawn.props.onSubmit({ preventDefault: () => {} });
  await sending;

  const [row] = await db.select().from(clientSubmissions);
  assert.deepEqual(row!.origin, { landing: "/chef-inhuren", referrer: "google.nl", utm_source: "google", utm_campaign: "hotels" });
  assert.deepEqual(row!.rawPayload, { message: null }, "beside the answers, not among them");
});

test("the contact form and the chef sign-up pass on where the visitor came from as well", async () => {
  await db.insert(forms).values({ id: "f", slug: "chef-apply", title: "Aanmelden", status: "published" });
  const { ContactForm } = await import("@/app/contact-us/ContactForm");
  const { ApplyForm } = await import("@/app/sollicitatie/ApplyForm");
  const send = (page: unknown) =>
    actionOf(page, { prop: "send" }) as unknown as (values: object, origin: object) => Promise<{ ok: boolean }>;

  const values = { name: "Anna Jansen", email: "anna@test.invalid", message: "Bel mij", __hp: "" };
  assert.ok((await send(ContactForm())(values, { landing: "/our-offer" })).ok);
  const form = (await getPublishedForm("chef-apply"))!;
  assert.ok((await send(ApplyForm({ form }))({ __hp: "" }, { landing: "/work-with-us" })).ok);

  assert.deepEqual((await db.select().from(clientSubmissions)).map((row) => row.origin), [{ landing: "/our-offer" }]);
  assert.deepEqual((await db.select().from(chefSubmissions)).map((row) => row.origin), [{ landing: "/work-with-us" }]);
});
