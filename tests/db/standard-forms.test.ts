/** The staff request form as the seed makes it, and what a second seed does to a form in use. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { deleteField, deleteSection, updateField } from "@/app/(admin)/admin/business/forms/[slug]/actions";
import { db } from "@/lib/db/client";
import { formFields, forms, formSections } from "@/lib/db/schema";
import { submitClientRequest } from "@/lib/domain/client-requests";
import { getPublishedForm, publicForm } from "@/lib/domain/forms";
import { requestRoleLabel, roleForShift } from "@/lib/domain/request-role";
import { addDaysToKey, amsterdamDayKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { stubModule } from "../_support/preload";

// Checks which database a script opens. This test has its own.
stubModule(join(process.cwd(), "scripts/lib/ops-db.mjs"), {});

useDatabase();

async function seed() {
  const { seedForms } = await import("@/lib/db/seed-forms");
  await seedForms(db as never);
}
const DATE = "fld_cr_date_needed";
const day = (days: number) => addDaysToKey(amsterdamDayKey(new Date()), days);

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

/** The answers to "Wat zoekt u?" that the seed gave before kitchen helpers and hosts were in it. */
const EARLIER = [
  { value: "chef", label: "Chef / kok" },
  { value: "sous_chef", label: "Sous-chef" },
  { value: "chef_de_partie", label: "Chef de partie" },
  { value: "commis", label: "Commis" },
  { value: "bediening", label: "Bediening / service" },
  { value: "runner", label: "Runner" },
  { value: "recruitment", label: "Werving & selectie" },
  { value: "anders", label: "Anders / weet ik nog niet" },
];
const ROLE = "fld_cr_role_sought";
const answers = async () =>
  (await getPublishedForm("client-request"))!.sections[0]!.fields.find((f) => f.key === "role_sought")?.options;

/** What the office does in the form builder: one answer per line, "word:Label". */
async function saveInBuilder(options: { value: string; label: string }[]) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ label: "Wat zoekt u?", type: "select", required: "on", isVisible: "on" })) form.set(key, value);
  form.set("options", options.map((o) => `${o.value}:${o.label}`).join("\n"));
  await redirectOf(updateField("client-request", ROLE, form));
}

test("a client can ask for a kitchen helper or a host, and the office can read every answer", async () => {
  await seed();
  const options = (await answers())!;
  assert.deepEqual(options.filter((o) => ["keukenhulp", "host"].includes(o.value)).map((o) => o.label), ["Keukenhulp", "Host(ess)"]);
  for (const { value } of options) assert.doesNotMatch(requestRoleLabel(value), /_|^—$/, value);
  // Without a role for the shift the office picks one: only for the answers that are none.
  assert.deepEqual(options.filter((o) => !roleForShift("native_request", o.value)).map((o) => o.value), ["chef", "recruitment", "anders"]);
});

test("the earlier standard answers are replaced, also when the office saved them unchanged", async (t) => {
  const said = t.mock.method(console, "log", () => {});
  await signIn({ role: "owner" });
  await seed();
  const now = await answers();
  await saveInBuilder(EARLIER);
  assert.deepEqual(await answers(), EARLIER);
  for (let run = 0; run < 2; run++) {
    await seed();
    assert.deepEqual(await answers(), now);
  }
  assert.equal(said.mock.callCount(), 0);
});

test("answers the office changed stay, and the seed says so", async (t) => {
  const said = t.mock.method(console, "log", () => {});
  await signIn({ role: "owner" });
  await seed();
  const own = [
    [...EARLIER, { value: "pizzabakker", label: "Pizzabakker" }],
    EARLIER.slice(1),
    [...EARLIER].reverse(),
    EARLIER.map((o) => (o.value === "commis" ? { ...o, label: "Leerling-kok" } : o)),
  ];
  for (const [i, options] of own.entries()) {
    await saveInBuilder(options);
    await seed();
    assert.deepEqual(await answers(), options);
    assert.equal(said.mock.callCount(), i + 1);
    assert.match(String(said.mock.calls[i]!.arguments[0]), /client-request.*"Wat zoekt u\?".*stay/);
  }
});

test("a question or part that the office removed does not come back", async () => {
  await signIn({ role: "owner" });
  await seed();
  await redirectOf(deleteField("client-request", ROLE));
  await redirectOf(deleteSection("chef-apply", "sec_ca_1"));
  await seed();
  assert.equal(await answers(), undefined);
  assert.equal((await getPublishedForm("client-request"))!.sections[0]!.fields.length, 9);
  assert.deepEqual((await getPublishedForm("chef-apply"))!.sections, []);
});

test("a removed question that an earlier seed put back is in use, and gets the new answers like any other", async () => {
  await signIn({ role: "owner" });
  await seed();
  const now = await answers();
  const [question] = await db.select().from(formFields).where(eq(formFields.id, ROLE));
  await redirectOf(deleteField("client-request", ROLE));
  await db.insert(formFields).values({ ...question!, label: "Wat zoek je?", options: EARLIER });

  await seed();
  assert.deepEqual(await answers(), now);
  const [kept] = await db.select().from(formFields).where(eq(formFields.id, ROLE));
  assert.equal(kept!.label, "Wat zoekt u?");
});
