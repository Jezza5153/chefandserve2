/** What the onboarding form knows about the papers of a chef. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefDocuments, chefs, formFields, forms, formSections } from "@/lib/db/schema";
import { getPublishedForm } from "@/lib/domain/forms";
import { getChefByUserId, hydrateFormState, saveOnboardingDraft, submitOnboarding } from "@/lib/domain/onboarding";

import { useDatabase } from "../_support/db";
import { chefLogin } from "./_chef-portal";

useDatabase();

beforeEach(async () => {
  await db.insert(forms).values({ id: "f", slug: "chef-onboarding", title: "f", status: "published" });
  await db.insert(formSections).values({ id: "s", formId: "f", title: "s" });
  const field = { formId: "f", sectionId: "s", kind: "system" as const, required: true };
  await db.insert(formFields).values([
    { ...field, id: "front", key: "front", type: "file", label: "Voorkant ID", systemKey: "chef.doc_id_front" },
    { ...field, id: "until", key: "until", type: "date", label: "ID geldig tot", systemKey: "chef.id_expires_at" },
    { ...field, id: "street", key: "street", type: "text", label: "Straat", systemKey: "chef.street" },
  ]);
});

const paper = (chefId: string, v: Partial<typeof chefDocuments.$inferInsert>) =>
  db.insert(chefDocuments).values({ chefId, type: "id_copy_front", status: "uploaded", filename: "voor.pdf", r2Key: crypto.randomUUID(), ...v });
const until = async (id: string) => (await db.select().from(chefs).where(eq(chefs.id, id)))[0]!.idExpiresAt;

for (const [what, papers, filled, filename] of [
  ["a copy that waits for the office is there", [{ status: "uploaded" }], true, "voor.pdf"],
  ["a copy the office refused has to come again", [{ status: "rejected" }], false, null],
  ["a copy that ran out has to come again", [{ status: "verified", expiresAt: new Date("2020-01-01") }], false, null],
  ["a new copy after a refused one is there", [{ status: "rejected", filename: "oud.pdf" }, { status: "uploaded" }], true, "voor.pdf"],
  ["an approved passport is front and back at once", [{ type: "id_document", status: "verified", expiresAt: new Date("2090-01-01"), filename: "paspoort.pdf" }], true, "paspoort.pdf"],
] as const) {
  test(what, async () => {
    const { user, chef } = await chefLogin();
    for (const v of papers) await paper(chef.id, v);
    const form = (await getPublishedForm("chef-onboarding"))!;
    const state = await hydrateFormState(form, (await getChefByUserId(user.id))!);
    assert.deepEqual(state.front, { value: null, filled, filename });
    const sent = await submitOnboarding({ userId: user.id, values: { until: "2030-01-01", street: "Dorpsstraat" } });
    assert.deepEqual(sent.ok ? [] : Object.keys(sent.fieldErrors ?? {}), filled ? [] : ["front"]);
  });
}

for (const [name, save] of [["a draft", saveOnboardingDraft], ["sending it in", submitOnboarding]] as const) {
  test(`${name} leaves the last day of an ID alone once the office checked it`, async () => {
    const { user, chef } = await chefLogin({ idExpiresAt: "2090-01-01" });
    await paper(chef.id, { status: "verified", expiresAt: new Date("2090-01-01") });
    assert.equal((await save({ userId: user.id, values: { until: "2095-05-05", street: "Dorpsstraat" } })).ok, true);
    const [row] = await db.select().from(chefs).where(eq(chefs.id, chef.id));
    assert.deepEqual([row!.idExpiresAt, row!.street], ["2090-01-01", "Dorpsstraat"]);
  });
}

test("an ID that was refused and sent again: the day the office read stays, and the chef loses nothing", async () => {
  const { user, chef } = await chefLogin({ idExpiresAt: "2090-01-01", street: "Oude straat", bsnEncrypted: "x" });
  await paper(chef.id, { type: "id_document", status: "verified", expiresAt: new Date("2090-01-01") });
  const save = (values: Record<string, string>) => saveOnboardingDraft({ userId: user.id, values });
  for (const status of ["rejected", "uploaded"] as const) {
    await paper(chef.id, { status });
    assert.equal((await save({ until: "2095-05-05", street: "" })).ok, true);
  }
  const [row] = await db.select().from(chefs).where(eq(chefs.id, chef.id));
  assert.deepEqual([row!.idExpiresAt, row!.street, row!.bsnEncrypted], ["2090-01-01", "Oude straat", "x"]);
});

test("a chef whose ID was refused halfway keeps what was saved, and only sends the ID again", async () => {
  const { user, chef } = await chefLogin();
  await paper(chef.id, { status: "uploaded" });
  assert.equal((await saveOnboardingDraft({ userId: user.id, values: { until: "2095-05-05", street: "Dorpsstraat" } })).ok, true);
  await db.update(chefDocuments).set({ status: "rejected" });

  const send = () => submitOnboarding({ userId: user.id, values: {} });
  const refused = await send();
  assert.deepEqual(refused.ok ? [] : Object.keys(refused.fieldErrors ?? {}), ["front"]);
  await paper(chef.id, { status: "uploaded" });
  assert.deepEqual(await send(), { ok: true });
  const [row] = await db.select().from(chefs).where(eq(chefs.id, chef.id));
  assert.deepEqual([row!.idExpiresAt, row!.street, row!.onboardingStatus], ["2095-05-05", "Dorpsstraat", "submitted"]);
});

test("a chef fills in the last day while nobody has checked the ID, or after it ran out", async () => {
  const { user, chef } = await chefLogin({ idExpiresAt: "2020-01-01" });
  await paper(chef.id, { status: "uploaded" });
  const save = (day: string) => saveOnboardingDraft({ userId: user.id, values: { until: day } });
  assert.equal((await save("2095-05-05")).ok, true);
  assert.equal(await until(chef.id), "2095-05-05");

  await paper(chef.id, { status: "verified", expiresAt: new Date("2020-01-01") });
  assert.equal((await save("2096-06-06")).ok, true);
  assert.equal(await until(chef.id), "2096-06-06");
});
