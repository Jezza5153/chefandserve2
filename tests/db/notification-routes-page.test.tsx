/** /admin/system/notifications: it says who really gets a message, and saving does what it says. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import RoutesPage from "@/app/(admin)/admin/system/notifications/page";
import { db } from "@/lib/db/client";
import { notificationRoutes, roles, userRoles, users } from "@/lib/db/schema";
import { ALL_EVENTS, invalidateCache, recipientsFor } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { actionOn, form, show, textOf } from "./_hours";

useDatabase();
beforeEach(() => invalidateCache());

const EVENT = "client_portal_request";
const open = () => RoutesPage({ searchParams: Promise.resolve({}) });

/** What the page shows for one event: the form as a person sees it, and what is filled in. */
async function part(event: string) {
  const html = show(await open());
  const found = html.split("<form").find((f) => f.includes(`value="${event}"`))!;
  const input = found.match(/<input[^>]*name="recipients"[^>]*>/)![0];
  return {
    text: textOf(`<form${found}`),
    filledIn: input.match(/ value="([^"]*)"/)?.[1] ?? "",
    whenEmpty: input.match(/placeholder="([^"]*)"/)![1],
  };
}

async function save(fields: { recipients: string; enabled?: "on" }) {
  await redirectOf(actionOn(await open(), "saveRoute")(form({ event: EVENT, ...fields })));
  invalidateCache();
}

async function makeOwner() {
  const owner = await makeUser({ status: "active" });
  const [role] = await db.insert(roles).values({ key: "owner", label: "Eigenaar" }).returning();
  await db.insert(userRoles).values({ userId: owner.id, roleId: role!.id });
  return owner;
}

test("nothing set: the field is empty and the page names the owners who get it", async () => {
  await signIn({ role: "super_admin" });
  const owner = await makeOwner();
  const { text, filledIn, whenEmpty } = await part(EVENT);
  assert.equal(filledIn, "");
  assert.equal(whenEmpty, "leeg = alle actieve eigenaren");
  assert.match(text, new RegExp(`Krijgt het nu: ${owner.email}\\.`));
  assert.equal((await part("error_critical")).whenEmpty, "leeg = alle actieve super admins");
});

test("saving an empty field keeps following the owners, also with a new address", async () => {
  await signIn({ role: "super_admin" });
  const owner = await makeOwner();
  await save({ recipients: (await part(EVENT)).filledIn, enabled: "on" });
  await db.update(users).set({ email: "nieuw@test.invalid" }).where(eq(users.id, owner.id));
  assert.deepEqual(await recipientsFor(EVENT), ["nieuw@test.invalid"]);
});

test("somebody chosen: that is filled in; switched off: nobody gets it, and the choice is kept", async () => {
  await signIn({ role: "super_admin" });
  await makeOwner();
  await save({ recipients: "planner@test.invalid", enabled: "on" });
  let shown = await part(EVENT);
  assert.equal(shown.filledIn, "planner@test.invalid");
  assert.match(shown.text, /Krijgt het nu: planner@test\.invalid\./);

  await save({ recipients: "planner@test.invalid" });
  shown = await part(EVENT);
  assert.equal(shown.filledIn, "planner@test.invalid");
  assert.match(shown.text, /Nu krijgt niemand dit\./);
  assert.equal(await db.$count(notificationRoutes), 1);
});

test("the page explains a form in words, not in names from the code", async () => {
  await signIn({ role: "super_admin" });
  const { text } = await part("form:contact");
  assert.match(text, /Volgt: Nieuwe aanvraag of bericht via de website/);
  for (const event of ALL_EVENTS) assert.doesNotMatch(text, new RegExp(event));
});
