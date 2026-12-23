/** Taking back the agreement on the use of personal data, on the privacy page of both portals. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { sql } from "drizzle-orm";
import { cookies } from "next/headers";

import { db } from "@/lib/db/client";
import { auditLog, consentLog, emailMessages, privacyRequests } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails, revalidated, stubModule, transaction } from "../_support/preload";
import { show, words } from "./_chef-portal";

/** The page of the pretend request, as the middleware passes it on. */
let path = "/chef/privacy";
stubModule("next/headers", {
  cookies,
  headers: () => Promise.resolve(new Headers({ "x-cs-pathname": path, "x-forwarded-for": "192.0.2.7", "user-agent": "Test" })),
});
const load = async () => ({
  ...(await import("@/lib/consent")),
  ...(await import("@/lib/permissions")),
  pages: {
    chef: (await import("@/app/(chef)/chef/privacy/page")).default,
    client: (await import("@/app/(client)/client/privacy/page")).default,
  },
  Section: (await import("@/components/privacy/ConsentWithdrawal")).ConsentWithdrawal,
});

useDatabase();
const settings = env as Record<string, unknown>;
afterEach(() => {
  delete process.env.AVG_CONSENT_ENFORCED;
  delete settings.I18N_ENABLED;
  cookieJar.clear();
});
beforeEach(() => void (path = "/chef/privacy"));

type Portal = "chef" | "client";
type User = Awaited<ReturnType<typeof signIn>>;
const login = (portal: Portal) => signIn({ role: portal, grants: [], user: { kind: portal } });
const at = (portal: Portal) => {
  path = `/${portal}/privacy`;
  return { searchParams: Promise.resolve({}) };
};
/** The page as it stands, and its button: `press` is undefined when there is none. */
async function section(portal: Portal) {
  const { pages, Section, requireAuth } = await load();
  const html = await show(await pages[portal](at(portal)), path);
  const part = (await Section({ portal, user: (await requireAuth()).user })) as unknown;
  type Node = { props?: { action?: () => Promise<void>; children?: unknown } };
  const find = (node: unknown): (() => Promise<void>) | undefined =>
    Array.isArray(node) ? node.map(find).find(Boolean) : ((node as Node)?.props?.action ?? ((node as Node)?.props ? find((node as Node).props!.children) : undefined));
  return { text: words(html).replace(/.*(?=Je akkoord op|Your agreement on)/, ""), html, press: find(part) };
}
async function agree(user: User, portal: Portal) {
  const { recordConsent } = await load();
  await recordConsent({ userId: user.id, kind: portal });
  await recordConsent({ userId: user.id, kind: `${portal}_onboarding` });
}

for (const portal of ["chef", "client"] as const) {
  test(`a ${portal} takes the agreement back with one button, and it is written down`, async () => {
    const { hasCurrentConsent } = await load();
    const user = await login(portal);
    await agree(user, portal);
    const before = await section(portal);
    assert.match(before.html, /Trek mijn akkoord in</);
    await before.press!();
    // The pages the browser still holds are asked for again.
    assert.ok(revalidated.includes(`/${portal}`));

    assert.equal(await hasCurrentConsent({ userId: user.id, kind: portal }), false);
    assert.equal(await hasCurrentConsent({ userId: user.id, kind: `${portal}_onboarding` }), false);
    // Both sides of the story stay on record.
    const log = await db.select().from(consentLog);
    assert.equal(log.length, 4);
    assert.equal(log.filter((r) => r.documentKey.endsWith(":ingetrokken") && r.ip === "192.0.2.7").length, 2);
    const audit = (await db.select().from(auditLog)).filter((r) => r.action === "privacy.consent_withdrawn");
    assert.deepEqual(audit.map((r) => [r.userId, r.resourceId]), [[user.id, user.id]]);

    const after = await section(portal);
    assert.match(after.text, /^Je akkoord op het gebruik van je gegevens Je hebt je akkoord ingetrokken op \d+ \w+ \d{4}\./);
    assert.equal(after.press, undefined);
  });
}

test("the office hears it as a privacy request, once", async () => {
  const user = await login("chef");
  await agree(user, "chef");
  const { press } = await section("chef");
  await press!();
  await press!();
  const [request, ...more] = await db.select().from(privacyRequests);
  assert.equal(more.length, 0);
  assert.deepEqual([request!.userId, request!.type, request!.requesterKind, request!.status], [user.id, "other", "chef", "pending"]);
  assert.match(request!.reason!, /akkoord op het gebruik van gegevens ingetrokken/);
  assert.equal(mails.length, 1);
  assert.equal((await db.select().from(emailMessages)).length, mails[0]!.to.length);
});

test("two tabs in the same instant take it back once, and the office hears it once", async () => {
  await agree(await login("client"), "client");
  const { press } = await section("client");
  const run = transaction.run;
  let turns = 0;
  transaction.run = async (fn) => {
    // The other tab is done just before this one gets its turn.
    if (++turns > 1) return run(fn);
    await press!();
    return run(async (tx) => {
      const answer = await fn(tx);
      const { rows } = await (tx as TxConn).execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory'`);
      assert.deepEqual(rows, [{ n: 1 }], "looking and storing are one turn");
      return answer;
    });
  };
  try {
    await press!();
  } finally {
    transaction.run = run;
  }
  assert.ok(turns > 1);
  assert.equal((await db.select().from(consentLog)).filter((r) => r.documentKey.endsWith(":ingetrokken")).length, 2);
  assert.equal((await db.select().from(privacyRequests)).length, 1);
  assert.equal(mails.length, 1);
});

test("who took it back can agree again", async () => {
  const { hasCurrentConsent } = await load();
  const user = await login("client");
  await agree(user, "client");
  await (await section("client")).press!();
  await agree(user, "client");
  assert.equal(await hasCurrentConsent({ userId: user.id, kind: "client" }), true);
  assert.match((await section("client")).text, /Je gaf akkoord op/);
});

test("when the agreement is required the page says that the portal closes, and it does", async () => {
  process.env.AVG_CONSENT_ENFORCED = "true";
  const { requireAuth } = await load();
  const user = await login("client");
  await agree(user, "client");
  path = "/client/shifts";
  assert.ok(await requireAuth());
  const before = await section("client");
  assert.match(before.text, /gaat het portaal voor je dicht, tot je weer akkoord geeft.*Deze pagina en uitloggen blijven werken/);
  assert.match(before.text, /moeten we volgens de wet bewaren/);
  await before.press!();
  path = "/client/shifts";
  assert.match(String(await redirectOf(requireAuth())), /^\/client\/privacy/);
  assert.match((await section("client")).text, /blijft dicht tot je weer akkoord geeft/);
});

test("when the agreement is not required the page does not say that the portal closes", async () => {
  await agree(await login("chef"), "chef");
  const { text } = await section("chef");
  assert.match(text, /stopt er dan niets vanzelf/);
  assert.doesNotMatch(text, /gaat het portaal voor je dicht/);
});

test("without an agreement there is nothing to take back", async () => {
  await login("chef");
  const { text, press } = await section("chef");
  assert.match(text, /Je hebt nog geen akkoord gegeven/);
  assert.equal(press, undefined);
});

test("whoever views as somebody else cannot take back their agreement", async () => {
  const { withdrawConsent, hasCurrentConsent } = await load();
  const { takeBackAgreement } = await import("@/lib/domain/consent-withdrawal");
  const chef = await login("chef");
  await agree(chef, "chef");
  const admin = await signIn({ role: "super_admin", grants: [] });
  cookieJar.set("cs_impersonate_target", chef.id);
  cookieJar.set("cs_impersonate_actor", admin.id);
  const { text, press } = await section("chef");
  assert.match(text, /Je gaf akkoord op.*Alleen die persoon kan het akkoord intrekken/);
  assert.equal(press, undefined);
  // Nor without the page.
  assert.equal(await withdrawConsent({ userId: chef.id, kind: "chef" }), false);
  assert.equal(await takeBackAgreement({ userId: chef.id, portal: "chef" }), false);
  assert.equal(await hasCurrentConsent({ userId: chef.id, kind: "chef" }), true);
  assert.equal((await db.select().from(privacyRequests)).length, 0);
});

test("a chef who chose English reads it in English", async () => {
  settings.I18N_ENABLED = "true";
  await agree(await login("chef"), "chef");
  cookieJar.set("cs_locale", "en");
  const { text } = await section("chef");
  assert.match(text, /You agreed on \d+ \w+ \d{4}\. You can always take this back.*Take back my agreement/);
});
