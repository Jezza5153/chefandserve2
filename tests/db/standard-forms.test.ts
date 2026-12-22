/** The staff request form as the seed makes it, and what a second seed does to a form in use. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { formFields, forms, formSections } from "@/lib/db/schema";
import { submitClientRequest } from "@/lib/domain/client-requests";
import { getPublishedForm, publicForm } from "@/lib/domain/forms";

import { useDatabase } from "../_support/db";
import { stubModule } from "../_support/preload";

// Checks which database a script opens. This test has its own.
stubModule(join(process.cwd(), "scripts/lib/ops-db.mjs"), {});

useDatabase();

async function seed() {
  const { seedForms } = await import("@/lib/db/seed-forms");
  await seedForms(db as never);
}
const DATE = "fld_cr_date_needed";
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("the staff request form speaks to a client with u", async () => {
  await seed();
  const text = JSON.stringify(await getPublishedForm("client-request"));
  assert.match(text, /\bu\b.*\bUw\b/);
  assert.doesNotMatch(text, /\b(je|jij|jou|jouw)\b/i);
});

test("a public page gets the form, and nothing instead of an error when it cannot be read", async (t) => {
  await seed();
  assert.equal((await publicForm("client-request"))?.slug, "client-request");

  const logged = t.mock.method(console, "error", () => {});
  t.mock.method(db, "select", () => {
    throw new Error("no connection");
  });
  assert.equal(await publicForm("client-request"), null);
  assert.equal(logged.mock.callCount(), 1);
});

test("a staff request for a day in the past is refused, for today and later it is not", async () => {
  await seed();
  const ask = (date: string) =>
    submitClientRequest({
      values: {
        full_name: "Anna Jansen",
        company: "Hotel Test",
        email: "anna@test.invalid",
        phone: "020 555 01 23",
        role_sought: "chef",
        date_needed: date,
      },
    });
  const past = await ask(day(-1));
  assert.ok(!past.ok);
  assert.match(JSON.stringify(past), /date_needed.*in het verleden/);
  for (const days of [0, 30]) assert.ok((await ask(day(days))).ok, `in ${days} days`);
});

test("a second seed renews the old standard text and rule, and keeps what the office wrote", async () => {
  await seed();
  await db.update(forms).set({ description: "Bel ons gerust." }).where(eq(forms.id, "form_client_request"));
  await db.update(formSections).set({ title: "Jouw aanvraag" }).where(eq(formSections.id, "sec_cr_1"));
  await db.update(formFields).set({ label: "Wanneer heb je iemand nodig?", validation: null }).where(eq(formFields.id, DATE));
  await db.update(formFields).set({ label: "Welke rol?" }).where(eq(formFields.id, "fld_cr_role_sought"));

  await seed();
  const form = (await getPublishedForm("client-request"))!;
  assert.equal(form.description, "Bel ons gerust.");
  assert.equal(form.sections[0]!.title, "Uw aanvraag");
  const field = (key: string) => form.sections[0]!.fields.find((f) => f.key === key)!;
  assert.equal(field("role_sought").label, "Welke rol?");
  assert.equal(field("date_needed").label, "Wanneer heeft u iemand nodig?");
  assert.deepEqual(field("date_needed").validation, { notPast: true });
});
