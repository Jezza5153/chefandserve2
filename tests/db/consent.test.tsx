/** The agreement on using personal data: who can give it and what it opens. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { cookies } from "next/headers";
import { renderToStaticMarkup } from "react-dom/server";

import { ConsentGate, ConsentWindow, nextInCycle } from "@/components/ConsentGate";
import { db } from "@/lib/db/client";
import { consentLog } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, redirectOf, signIn } from "../_support/factories";
import { cookieJar, stubModule } from "../_support/preload";

/** The page of the pretend request, as the middleware passes it on. */
let path = "/chef";
stubModule("next/headers", {
  cookies,
  headers: () => Promise.resolve(new Headers({ "x-cs-pathname": path })),
});
const load = async () => ({
  ...(await import("@/lib/consent")),
  ...(await import("@/lib/permissions")),
});

useDatabase();
afterEach(() => {
  delete process.env.AVG_CONSENT_ENFORCED;
  cookieJar.clear();
});

/** A super admin looks at the portal as a new chef. */
async function viewAsChef() {
  const chef = await signIn({ role: "chef", grants: [], user: { kind: "chef" } });
  const admin = await signIn({ role: "super_admin", grants: [] });
  cookieJar.set("cs_impersonate_target", chef.id);
  cookieJar.set("cs_impersonate_actor", admin.id);
  return chef;
}

/* ---------- giving it ---------- */

test("the person who is logged in gives the agreement", async () => {
  const { recordConsent, hasCurrentConsent } = await load();
  const chef = await signIn({ user: { kind: "chef" } });
  assert.equal(await recordConsent({ userId: chef.id, kind: "chef" }), true);
  assert.equal(await hasCurrentConsent({ userId: chef.id, kind: "chef" }), true);
});

test("nothing is recorded while a super admin views as somebody else", async () => {
  const { recordConsent, requireAuth } = await load();
  const chef = await viewAsChef();
  assert.equal((await requireAuth()).user.id, chef.id);
  for (const kind of ["chef", "client", "chef_onboarding"] as const) {
    assert.equal(await recordConsent({ userId: chef.id, kind }), false);
  }
  assert.equal((await db.select().from(consentLog)).length, 0);
});

/* ---------- when it is required ---------- */

test("without the agreement only the privacy page of the own portal is open", async () => {
  const { requireAuth, requireRole, recordConsent } = await load();
  process.env.AVG_CONSENT_ENFORCED = "true";
  for (const kind of ["chef", "client"] as const) {
    const user = await signIn({ role: kind, grants: [], user: { kind } });
    path = `/${kind}/shifts/1`;
    const privacy = `/${kind}/privacy?next=${encodeURIComponent(path)}`;
    assert.equal(await redirectOf(requireAuth()), privacy);
    assert.equal(await redirectOf(requireRole(kind)), privacy);
    path = `/${kind}/privacy`;
    assert.ok(await requireAuth());

    await recordConsent({ userId: user.id, kind });
    path = `/${kind}/shifts/1`;
    assert.ok(await requireAuth());
  }
});

test("the agreement stops nobody when it is not required, and never a colleague", async () => {
  const { requireAuth } = await load();
  path = "/chef";
  await signIn({ role: "chef", grants: [], user: { kind: "chef" } });
  assert.ok(await requireAuth());
  process.env.AVG_CONSENT_ENFORCED = "true";
  await signIn({ role: "owner" });
  assert.ok(await requireAuth());
});

test("viewing as a chef without an agreement still works when it is required", async () => {
  const { requireAuth } = await load();
  process.env.AVG_CONSENT_ENFORCED = "true";
  path = "/chef";
  const chef = await viewAsChef();
  assert.equal((await requireAuth()).user.id, chef.id);
});

test("routes outside the pages ask for the agreement too", async () => {
  const { recordConsent } = await load();
  process.env.AVG_CONSENT_ENFORCED = "true";
  const chef = await signIn({ role: "chef", grants: [], user: { kind: "chef" } });
  const id = { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000000" }) };
  const arrival = await import("@/app/api/chef/arrival/route");
  const document = await import("@/app/api/chef-document/[id]/route");
  const photo = await import("@/app/api/chef-photo/[id]/route");
  const answers = async () => [
    (await arrival.POST(new Request("http://localhost", { method: "POST", body: "{}" }))).status,
    (await document.GET(new Request("http://localhost"), id)).status,
    (await photo.GET(new Request("http://localhost"), id)).status,
  ];
  await makeChef({ userId: chef.id });
  assert.deepEqual(await answers(), [403, 403, 403]);
  await recordConsent({ userId: chef.id, kind: "chef" });
  assert.ok((await answers()).every((status) => status !== 403));
});

test("sending in the onboarding form is for the person, not for whoever is viewing as them", async () => {
  await viewAsChef();
  const { submitOnboardingAction } = await import("@/app/(chef)/chef/onboarding/actions");
  assert.deepEqual(await submitOnboardingAction({}), { ok: false, error: "viewing-as" });
});

/* ---------- the window ---------- */

const window = { privacyHref: "/privacy-chef", acceptAction: async () => {} };

test("a voluntary agreement is a modal that can wait, below the banner of Bekijk als", () => {
  const html = renderToStaticMarkup(<ConsentGate {...window} enforce={false} />);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /z-\[45\]/); // the banner has z-50, the menu at the bottom z-40
  assert.match(html, /Akkoord en doorgaan/);
  assert.match(html, /later beslissen/);
});

test("a required agreement does not lie over the privacy page and cannot be dismissed", () => {
  const html = renderToStaticMarkup(<ConsentGate {...window} enforce />);
  assert.match(html, /aria-modal="false"/);
  assert.doesNotMatch(html, /fixed inset-0|later beslissen|Sluiten/);
  assert.match(html, /Akkoord en doorgaan/);
});

test("viewing as somebody else shows no button to agree, and it can be closed", () => {
  for (const enforce of [true, false]) {
    const html = renderToStaticMarkup(<ConsentWindow {...window} enforce={enforce} viewingAs />);
    assert.doesNotMatch(html, /Akkoord en doorgaan/);
    assert.match(html, /Alleen die persoon kan\s+akkoord geven/);
    assert.match(html, /Sluiten/);
  }
});

test("Tab goes round in the window and reaches Stop", () => {
  const items = ["agree", "read", "later", "stop"];
  assert.equal(nextInCycle(items, null, false), "agree");
  assert.equal(nextInCycle(items, "later", false), "stop");
  assert.equal(nextInCycle(items, "stop", false), "agree");
  assert.equal(nextInCycle(items, "agree", true), "stop");
  assert.equal(nextInCycle(items, "read", true), "agree");
});
