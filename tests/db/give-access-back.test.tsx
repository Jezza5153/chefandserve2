/** Access to the portal that was withdrawn can be given back from the page of the chef or client. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

const PAGES = {
  chef: { Page: ChefPage, make: makeChef },
  client: { Page: ClientPage, make: makeClient },
} as const;
const BUTTON = /Toegang teruggeven/;

for (const kind of ["chef", "client"] as const) {
  const { Page, make } = PAGES[kind];
  const open = async (id: string, query: Record<string, string> = {}) =>
    Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
  const read = async (id: string, query?: Record<string, string>) => words(await show(await open(id, query), "/admin"));

  test(`the office gives a ${kind} the access back: logging in works again and there is a mail`, async () => {
    await signIn({ role: "owner" });
    const login = await makeUser({ kind, status: "disabled" });
    const record = await make({ userId: login.id });
    assert.match(await read(record.id), BUTTON);
    const to = await redirectOf(actionOf(await open(record.id), { prop: "giveBack" })(new FormData()));
    assert.equal((await db.select().from(users).where(eq(users.id, login.id)))[0]!.status, "active");
    assert.deepEqual(mails.map((mail) => mail.to), [[login.email]]);
    const after = await read(record.id, Object.fromEntries(new URL(to, "https://x.test").searchParams));
    assert.doesNotMatch(after, BUTTON);
  });

  test(`while looking along as somebody else nobody gives a ${kind} the access back`, async () => {
    const me = await signIn({ role: "owner" });
    const login = await makeUser({ kind, status: "disabled" });
    const record = await make({ userId: login.id });
    const button = actionOf(await open(record.id), { prop: "giveBack" });
    cookieJar.set("cs_impersonate_target", "somebody");
    cookieJar.set("cs_impersonate_actor", me.id);
    assert.match(await redirectOf(button(new FormData())), /=viewing_as$/);
    assert.equal((await db.select().from(users).where(eq(users.id, login.id)))[0]!.status, "disabled");
    assert.equal(mails.length, 0);
  });

  test(`a ${kind} with access, without a login or with erased details has no such button`, async () => {
    await signIn({ role: "owner" });
    const active = await make({ userId: (await makeUser({ kind, status: "active" })).id });
    const erased = await make({ userId: (await makeUser({ kind, status: "disabled" })).id, email: null });
    for (const { id } of [active, await make(), erased]) assert.doesNotMatch(await read(id), BUTTON);
  });
}

test("the page of a chef says where the chef came from, and nothing when that is not known", async () => {
  await signIn({ role: "owner" });
  const read = async (id: string) =>
    words(await show(await ChefPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }), "/admin"));
  assert.match(await read((await makeChef({ origin: { how: "telefoon" } })).id), /Kwam binnen via: gevonden via: Telefoon/);
  assert.doesNotMatch(await read((await makeChef()).id), /Kwam binnen via/);
});
