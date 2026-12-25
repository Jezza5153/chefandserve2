/** The free fields of both profile pages: how long they may be, and what somebody reads when it is too much. */
import assert from "node:assert/strict";
import { test } from "node:test";

import ChefProfilePage from "@/app/(chef)/chef/profile/page";
import ClientProfilePage from "@/app/(client)/client/profile/page";
import { db } from "@/lib/db/client";
import { chefs, clientChangeRequests, clients, profileChangeRequests } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeClient, redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { actionOf, chefLogin, show } from "./_chef-portal";

useDatabase();

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const query = () => ({ searchParams: Promise.resolve({}) }) as never;
const chefAction = async (prop: "saveAction" | "requestAction") => actionOf(await ChefProfilePage(query()), { prop });
const clientAction = async (prop: "saveAction" | "requestAction") => actionOf(await ClientProfilePage(query()), { prop });
/** Per field on the screen that holds free text: how much it takes. */
const limits = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<(?:input|textarea)(?![^>]*type="(?:hidden|checkbox)")[^>]*>/g)].map(([tag]) => [
      / name="([^"]*)"/.exec(tag)![1],
      Number(/ maxlength="(\d+)"/i.exec(tag)?.[1]),
    ]),
  );

test("every free field of a chef has a maximum, and the server keeps to the same one", async () => {
  await chefLogin({ city: "Utrecht" });
  const max = limits(await show(await ChefProfilePage(query()), "/chef/profile"));
  assert.deepEqual(Object.keys(max).sort(), ["city", "languages", "phone", "specialties"]);
  const save = await chefAction("saveAction");
  for (const [name, most] of Object.entries(max)) {
    assert.ok(most > 0, name);
    assert.match(String(await save(form({ [name]: "x".repeat(most + 1) }))), new RegExp(`dit is te lang\\. Het mag hooguit ${most} tekens zijn\\.$`), name);
    assert.equal((await db.select().from(chefs))[0]!.city, "Utrecht", name);
    assert.equal(await redirectOf(save(form({ city: "Utrecht", [name]: "x".repeat(most) }))), "/chef/profile?ok=saved", name);
    await db.update(chefs).set({ city: "Utrecht" });
  }
});

test("a chef who reads English is told in English, with the name of the field on the screen", async (t) => {
  await chefLogin();
  Object.assign(env, { I18N_ENABLED: "true" });
  t.after(() => void Object.assign(env, { I18N_ENABLED: undefined }));
  cookieJar.set("cs_locale", "en");
  const save = await chefAction("saveAction");
  assert.equal(await save(form({ city: "x".repeat(101) })), "City: this is too long. Use at most 100 characters.");
});

test("a chef with a longer text from before can save the rest, and cannot make another one that long", async () => {
  const old = { city: "s".repeat(150), specialties: `${"lang\r\n".repeat(600)}einde`, languages: Array.from({ length: 60 }, (_, i) => `taal${i}`) };
  const { chef } = await chefLogin({ ...old, phone: "0201234567" });
  const save = await chefAction("saveAction");
  // A browser gives back what the page put in the fields.
  const asShown = { city: old.city, specialties: old.specialties.replaceAll("\r\n", "\n"), languages: old.languages.join(", ") };
  assert.equal(await redirectOf(save(form({ ...asShown, phone: "0207654321" }))), "/chef/profile?ok=saved");
  const [now] = await db.select().from(chefs);
  assert.deepEqual([now!.id, now!.phone, now!.city, now!.languages], [chef.id, "0207654321", old.city, old.languages]);
  for (const name of ["city", "specialties", "languages"] as const) {
    assert.match(String(await save(form({ ...asShown, [name]: `${asShown[name]}, x` }))), /dit is te lang/, name);
  }
});

test("a client with a longer text from before can save the rest", async () => {
  const user = await signIn({ user: { kind: "client" } });
  const old = {
    contactName: "n".repeat(201), phone: "0".repeat(61), email: `${"e".repeat(260)}@test.invalid`, shiftAddress: "a".repeat(501),
    city: "c".repeat(101), shiftArrivalNotes: "i".repeat(2001), billingEmail: `${"b".repeat(260)}@test.invalid`,
  };
  await makeClient({ userId: user.id, ...old });
  const save = await clientAction("saveAction");
  assert.equal(await redirectOf(save(form({ ...old, clientType: "" }))), "/client/profile?ok=saved");
  assert.equal(await redirectOf(save(form({ ...old, city: "Utrecht" }))), "/client/profile?ok=saved");
  assert.equal((await db.select().from(clients))[0]!.city, "Utrecht");
  for (const name of Object.keys(old)) assert.match(String(await save(form({ ...old, [name]: "z".repeat(2002) }))), /dit is te lang/, name);
});

test("a line end counts once, as it does while typing", async () => {
  await chefLogin();
  const save = await chefAction("saveAction");
  assert.equal(await redirectOf(save(form({ specialties: "a\r\n".repeat(1000) }))), "/chef/profile?ok=saved");
});

test("a request of a chef that is too long is not sent", async () => {
  await chefLogin();
  const ask = await chefAction("requestAction");
  const good = { field: "fullName", proposed: "Chef Nieuw", reason: "Getrouwd" };
  assert.match(String(await ask(form({ ...good, proposed: "x".repeat(201) }))), /^Naam: dit is te lang/);
  assert.match(String(await ask(form({ ...good, reason: "x".repeat(1001) }))), /^Toelichting.*: dit is te lang/);
  assert.deepEqual([await db.select().from(profileChangeRequests), mails], [[], []]);
});

/** A contact person of a client is logged in. */
async function clientLogin() {
  const user = await signIn({ user: { kind: "client" } });
  await makeClient({ userId: user.id, city: "Utrecht" });
}

test("every free field of a client has a maximum, and the server keeps to the same one", async () => {
  await clientLogin();
  const max = limits(await show(await ClientProfilePage(query()), "/client/profile"));
  assert.deepEqual(
    Object.keys(max).sort(),
    ["billingEmail", "city", "contactName", "email", "phone", "shiftAddress", "shiftArrivalNotes"],
  );
  const save = await clientAction("saveAction");
  for (const [name, most] of Object.entries(max)) {
    assert.ok(most > 0, name);
    assert.match(String(await save(form({ [name]: "x".repeat(most + 1) }))), new RegExp(`dit is te lang\\. Het mag hooguit ${most} tekens zijn\\.$`), name);
    assert.equal((await db.select().from(clients))[0]!.city, "Utrecht", name);
    assert.equal(await redirectOf(save(form({ city: "Utrecht", [name]: "x".repeat(most) }))), "/client/profile?ok=saved", name);
    await db.update(clients).set({ city: "Utrecht" });
  }
});

test("a request of a client that cannot be sent says why, and nothing is sent", async () => {
  await clientLogin();
  const ask = await clientAction("requestAction");
  const good = { field: "companyName", proposed: "Hotel Nieuw", reason: "Overname" };
  for (const [wrong, why] of [
    [{ proposed: "x".repeat(201) }, /^Bedrijfsnaam: dit is te lang\. Het mag hooguit 200 tekens zijn\.$/],
    [{ field: "kvk", proposed: "1".repeat(61) }, /^KvK-nummer: dit is te lang/],
    [{ reason: "x".repeat(1001) }, /^Toelichting: dit is te lang/],
    [{ reason: "x" }, /^Vul alle velden in/],
    [{ field: "status" }, /^Vul alle velden in/],
    [{ field: "paymentTermsDays", proposed: "300" }, /^Betaaltermijn klopt niet/],
  ] as const) {
    assert.match(String(await ask(form({ ...good, ...wrong }))), why);
  }
  assert.deepEqual([await db.select().from(clientChangeRequests), mails], [[], []]);
  assert.equal(await redirectOf(ask(form(good))), "/client/profile?ok=requested");
  assert.equal((await db.select().from(clientChangeRequests)).length, 1);
});
