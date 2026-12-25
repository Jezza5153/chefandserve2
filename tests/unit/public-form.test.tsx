/** What a visitor notices in the forms on the public pages. */
import assert from "node:assert/strict";
import { test } from "node:test";
import Link from "next/link";
import { renderToStaticMarkup } from "react-dom/server";

import { ContactForm } from "@/app/contact-us/ContactForm";
import { ClientRequestForm } from "@/app/horeca-personeel-aanvragen/ClientRequestForm";
import { ApplyForm } from "@/app/sollicitatie/ApplyForm";
import { Input, Select, Textarea } from "@/components/forms/Fields";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { FormMessage, PublicField } from "@/components/forms/PublicForm";
import { sendForm } from "@/lib/forms/send";
import type { FieldDTO, FieldType, FormDTO } from "@/lib/forms/types";

const OPTIONS = [
  { value: "a", label: "Eerste" },
  { value: "b", label: "Tweede" },
];

function field(key: string, type: FieldType, more: Partial<FieldDTO> = {}): FieldDTO {
  return {
    id: key,
    key,
    kind: "custom",
    systemKey: null,
    type,
    label: `Vraag ${key}`,
    helpText: null,
    placeholder: null,
    required: true,
    isVisible: true,
    isSensitive: false,
    options: type === "select" || type === "multiselect" ? OPTIONS : null,
    validation: null,
    documentType: null,
    ...more,
  };
}

const TYPES: FieldType[] = [
  "text", "textarea", "email", "phone", "number", "date", "select", "multiselect", "checkbox", "boolean", "heading",
];
const FORM: FormDTO = {
  id: "f",
  slug: "f",
  title: "Formulier",
  description: null,
  version: 1,
  sections: [{ id: "s", title: "Deel", description: null, fields: TYPES.map((t) => field(t, t)) }],
};

/** Input, select and textarea tags a visitor can see. */
const controls = (html: string) =>
  [...html.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)].map((m) => m[0]).filter((t) => !t.includes("aria-hidden"));

const PAGES = [
  ["staff request", <ClientRequestForm key="c" form={FORM} />],
  ["chef sign-up", <ApplyForm key="a" form={FORM} />],
  ["contact", <ContactForm key="m" />],
] as const;

test("the fields of the portals are 16 px on a phone too", () => {
  for (const element of [<Input key="i" />, <Select key="s" />, <Textarea key="t" />]) {
    assert.match(renderToStaticMarkup(element), /(?<!:)\btext-base\b/);
    assert.doesNotMatch(renderToStaticMarkup(element), /(?<![:\w-])(sm:|md:)?text-(xs|sm|\[)/);
  }
});

for (const [name, element] of PAGES) {
  const html = renderToStaticMarkup(element);

  test(`${name}: every field has its own label`, () => {
    const seen = controls(html);
    assert.ok(seen.length >= 6);
    for (const tag of seen) {
      const id = /\bid="([^"]+)"/.exec(tag)?.[1];
      if (id) assert.ok(html.includes(`<label for="${id}"`), `no label for ${tag}`);
      else assert.match(html, new RegExp(`<label[^>]*>${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^<]+</label>`));
    }
  });

  test(`${name}: text in a field is 16 px, so a phone does not zoom in`, () => {
    for (const tag of controls(html).filter((t) => !/type="(checkbox|radio)"/.test(t))) {
      assert.match(tag, /\btext-base\b/);
    }
  });

  test(`${name}: Enter sends the form, and the privacy statement is next to the button`, () => {
    assert.match(html, /<form /);
    const afterButton = html.slice(html.indexOf('<button type="submit"'));
    assert.match(afterButton, /href="\/privacybeleid"/);
  });

  test(`${name}: without JavaScript the visitor reads, before the first field, that it cannot be sent`, () => {
    const notice = /<noscript>(.*?)<\/noscript>/s.exec(html);
    assert.match(notice?.[1] ?? "", /werkt alleen als JavaScript aan staat.*href="tel:/s);
    assert.ok(html.indexOf("<noscript>") < html.indexOf(controls(html)[0]!));
  });
}

test("every kind of question can be answered", () => {
  const html = renderToStaticMarkup(<ApplyForm form={FORM} />);
  assert.match(html, /<legend[^>]*>Vraag multiselect/);
  assert.equal(html.match(/type="radio"/g)?.length, 2);
  assert.equal(html.match(/type="checkbox"/g)?.length, 3);
  assert.doesNotMatch(html, /for="[^"]*heading"/);
});

test("a screen reader hears which questions are required", () => {
  for (const type of TYPES.filter((t) => t !== "heading")) {
    const html = (required: boolean) =>
      renderToStaticMarkup(<PublicField field={field(type, type, { required })} id="veld" value={null} onChange={() => {}} />);
    const heard = /<(?:input|select|textarea)[^>]* required=""|<legend[^>]*>[^<]*<span class="[^"]*"> \*<\/span>/;
    assert.match(html(true), heard, type);
    assert.doesNotMatch(html(false), heard, type);
  }
});

test("a mistake is tied to its field", () => {
  for (const type of TYPES.filter((t) => t !== "heading")) {
    const html = renderToStaticMarkup(
      <PublicField
        field={field(type, type, { helpText: "Uitleg" })}
        id="veld"
        value={null}
        error="Vul dit veld in."
        onChange={() => {}}
      />,
    );
    assert.match(html, /aria-describedby="veld-help veld-error"/, type);
    assert.match(html, /<p id="veld-error"[^>]*>Vul dit veld in\.<\/p>/, type);
  }
});

test("the button to a form keeps the page open, and with it what we know of the visit", () => {
  for (const [to, href] of [["client", "/horeca-personeel-aanvragen"], ["chef", "/sollicitatie"]] as const) {
    // A plain <a> loads the whole site again.
    assert.equal(IntakeButton({ to }).type, Link);
    assert.match(renderToStaticMarkup(<IntakeButton to={to} />), new RegExp(`<a [^>]*href="${href}"`));
  }
});

test("when sending fails the visitor hears that nothing is lost and what to do", async () => {
  const outcomes = await Promise.all([
    sendForm(async () => {
      throw new Error("offline");
    }),
    sendForm(async () => ({ ok: false, error: "unknown_form" })),
    sendForm(async () => ({ ok: false, error: "rate_limited" })),
  ]);
  for (const o of outcomes) {
    assert.ok(!o.done && "message" in o);
    assert.match(o.message, /Alles wat is ingevuld staat er nog/);
    assert.match(o.message, /opnieuw/);
    assert.doesNotMatch(o.message, /offline|unknown|rate/);
  }
  const html = renderToStaticMarkup(<FormMessage text="Versturen is niet gelukt." call />);
  assert.match(html, /<a href="tel:\+31625182359"[^>]*>\+31 6 25 18 23 59<\/a>/);
});

test("what the server finds wrong with a field comes back as that field's mistake", async () => {
  const fieldErrors = { email: "Vul een geldig e-mailadres in." };
  assert.deepEqual(await sendForm(async () => ({ ok: false, error: "invalid", fieldErrors })), {
    done: false,
    fieldErrors,
  });
  assert.deepEqual(await sendForm(async () => ({ ok: true, submissionId: "1" })), { done: true });
});
