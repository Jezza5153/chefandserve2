/** The arrival text of a client: next to the one of the office, and to the chef only after a person took it over. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import type { ComponentProps, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BriefingSection } from "@/app/(admin)/admin/business/clients/[id]/_components/BriefingSection";
import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import ChefShiftPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import ProfilePage from "@/app/(client)/client/profile/page";
import { db } from "@/lib/db/client";
import { chefs, clients } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeJob, redirectOf, signIn } from "../_support/factories";
import { login, mails } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";
import { form } from "./_hours";

useDatabase();

/** A client, the office and a chef with a confirmed shift there; each one logs in by calling it. */
async function setup(v: Partial<typeof clients.$inferInsert> = {}) {
  const { client, chef, placement } = await makeJob();
  const as = async (user: Parameters<typeof signIn>[0]) => {
    const row = await signIn(user);
    const { session } = login;
    return { id: row.id, enter: () => void (login.session = session) };
  };
  const office = await as({ role: "owner" });
  const contact = await as({ user: { kind: "client" } });
  const cook = await as({ user: { kind: "chef" } });
  await db.update(clients).set({ userId: contact.id, ...v }).where(eq(clients.id, client.id));
  await db.update(chefs).set({ userId: cook.id }).where(eq(chefs.id, chef.id));

  const officePage = () => {
    office.enter();
    return ClientPage({ params: Promise.resolve({ id: client.id }), searchParams: Promise.resolve({}) });
  };
  return {
    officeHtml: async () => show(await officePage(), "/"),
    readOffice: async () => words(await show(await officePage(), "/")),
    /** The page as it is open now: call the answer to press "Briefing opslaan" on it, then or later. */
    openOffice: async () => {
      const save = actionOf(await officePage(), { prop: "opslaan" });
      return async (fields: Record<string, string>) => {
        office.enter();
        return redirectOf(save(form(fields)));
      };
    },
    saveOffice: async (fields: Record<string, string>) => redirectOf(actionOf(await officePage(), { prop: "opslaan" })(form(fields))),
    saveClient: async (shiftArrivalNotes: string) => {
      contact.enter();
      const page = await ProfilePage({ searchParams: Promise.resolve({}) } as never);
      return redirectOf(actionOf(page, { prop: "saveAction" })(form({ email: "main@test.invalid", shiftArrivalNotes })));
    },
    readClient: async () => {
      contact.enter();
      return words(await show(await ProfilePage({ searchParams: Promise.resolve({}) } as never), "/client/profile"));
    },
    readChef: async () => {
      cook.enter();
      const page = await ChefShiftPage({
        params: Promise.resolve({ placementId: placement.id }),
        searchParams: Promise.resolve({}),
      } as never);
      return words(await show(page, `/chef/shifts/${placement.id}`));
    },
    arrival: async () => (await db.select().from(clients).where(eq(clients.id, client.id)))[0]!.arrivalInstructions,
  };
}

test("what the client writes is shown to the office, and reaches the chef only after the office saved it", async () => {
  const s = await setup();
  assert.match(await s.readClient(), /Kantoor controleert dit en geeft het door aan de chef\./);
  await s.saveClient("Deur achter, code 4321");

  let office = await s.readOffice();
  assert.match(office, /Aankomst volgens de klant Deur achter, code 4321 De klant heeft dit aangepast op \d+ \w+ \d{4}\. De chef ziet nog niets over de aankomst\./);
  assert.match(office, /Overnemen/);
  assert.equal(await s.arrival(), null, "reading the page takes nothing over");
  assert.doesNotMatch(await s.readChef(), /Deur achter|4321/);

  // Taken over by a person, without the code.
  await s.saveOffice({ arrivalInstructions: "Deur achter" });
  const chef = await s.readChef();
  assert.match(chef, /Deur achter/);
  assert.doesNotMatch(chef, /4321/);
  office = await s.readOffice();
  assert.match(office, /Dit is anders dan de tekst van kantoor, en alleen die ziet de chef\./);
  assert.doesNotMatch(office, /De klant heeft dit aangepast/, "the office looked at it after the change");
});

test("a later change by the client is named, and the chef keeps the text of the office until then", async () => {
  const s = await setup({ shiftArrivalNotes: "Deur voor", arrivalInstructions: "Deur voor" });
  assert.match(await s.readOffice(), /Aankomst volgens de klant Deur voor De chef ziet deze tekst ook\./);

  // Saving something else in the profile is no change of this text.
  await s.saveClient("Deur voor");
  assert.doesNotMatch(await s.readOffice(), /aangepast op/);

  await s.saveClient("Deur links");
  assert.match(await s.readOffice(), /Deur links De klant heeft dit aangepast op .* en alleen die ziet de chef\./);
  const chef = await s.readChef();
  assert.match(chef, /Deur voor/);
  assert.doesNotMatch(chef, /Deur links/);

  await s.saveClient("");
  assert.match(await s.readOffice(), /De klant heeft de eigen tekst over de aankomst weggehaald op .* Klopt de tekst van kantoor nog\?/);
  assert.equal(await s.arrival(), "Deur voor");
});

test("a change is still named after the office saved a page that was open before it", async () => {
  const s = await setup({ shiftArrivalNotes: "Deur voor", arrivalInstructions: "Deur voor" });
  const save = await s.openOffice();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await s.saveClient("Deur links");
  assert.match(await save({ arrivalInstructions: "Deur voor", bringAlong: "Messen" }), /ok=briefing_saved/);
  assert.match(await s.readOffice(), /Deur links De klant heeft dit aangepast op /);
  assert.match(await s.readChef(), /Deur voor/);

  await s.saveOffice({ arrivalInstructions: "Deur voor", bringAlong: "Messen" });
  assert.doesNotMatch(await s.readOffice(), /aangepast op/, "now it was on the screen");
});

test("a very long text with code in it is shown as plain text, whole, and still reaches no chef", async () => {
  const s = await setup();
  const long = `<img src=x onerror="alert(1)"><script>alert(2)</script>${"deur ".repeat(380)}einde`; // Just within what the field takes.
  await s.saveClient(long);
  const html = await s.officeHtml();
  assert.doesNotMatch(html, /<script>alert|<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;deur /);
  assert.match(html, /deur einde</);
  assert.doesNotMatch(await s.readChef(), /alert|deur einde/);
});

test("a text from before is not called a change, and without one there is nothing to take over", async () => {
  const old = await setup({ shiftArrivalNotes: "Parkeren 5 euro per dag" });
  const text = await old.readOffice();
  assert.match(text, /Aankomst volgens de klant Parkeren 5 euro per dag De chef ziet nog niets over de aankomst\./);
  assert.doesNotMatch(text, /aangepast op/);
  assert.equal(mails.length, 0);
});

test("without a text of the client the card has no such part", async () => {
  assert.doesNotMatch(await (await setup()).readOffice(), /Aankomst volgens de klant/);
});

test("taking over puts the text in the field under what is there, and saves nothing by itself", () => {
  let saved = 0;
  const props: ComponentProps<typeof BriefingSection> = {
    huidig: { arrivalInstructions: "Deur voor", parkingInfo: null, dressCodeDefault: null, bringAlong: null },
    voorstellen: [],
    vanKlant: "Deur achter\r\nBel aan",
    aangepast: null,
    opslaan: async () => void saved++,
  };
  let drawn: unknown;
  function Capture() {
    drawn = BriefingSection(props);
    return null;
  }
  renderToStaticMarkup(<Capture />);

  type Element = ReactElement<Record<string, unknown>>;
  const find = (node: unknown, fits: (e: Element) => boolean): Element | undefined => {
    if (Array.isArray(node)) return node.map((child) => find(child, fits)).find(Boolean);
    const element = node as Element | null;
    if (!element?.props) return undefined;
    return fits(element) ? element : find(element.props.children, fits);
  };
  class Field {
    value = "Deur voor";
    focused = false;
    focus() {
      this.focused = true;
    }
  }
  const field = new Field();
  const page = globalThis as { HTMLTextAreaElement?: unknown };
  page.HTMLTextAreaElement = Field;
  try {
    const formOn = find(drawn, (e) => e.type === "form")!;
    (formOn.props.ref as { current: unknown }).current = {
      elements: { namedItem: (name: string) => (name === "arrivalInstructions" ? field : null) },
    };
    const press = find(formOn, (e) => e.type === "button" && typeof e.props.onClick === "function")!.props.onClick as () => void;
    press();
    // A second press of a hasty hand adds nothing.
    press();
  } finally {
    delete page.HTMLTextAreaElement;
  }
  assert.equal(field.value, "Deur voor\nDeur achter\nBel aan");
  assert.ok(field.focused);
  assert.equal(saved, 0);
});
