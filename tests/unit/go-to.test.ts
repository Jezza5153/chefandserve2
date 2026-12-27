/** Where an action sends somebody: everything on the screen is drawn anew, and the answer is in view. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { login, stubModule } from "../_support/preload";

let refreshed = 0;
let drawing = false;
let request: Promise<Headers>;
stubModule("next/cache", {
  refresh: () => {
    if (drawing) throw new Error("refresh can only be called from within a Server Action");
    refreshed++;
  },
});
stubModule("next/headers", { headers: () => request, cookies: () => Promise.resolve({ get: () => undefined }) });
afterEach(() => {
  refreshed = 0;
  drawing = false;
  login.session = null;
});

/** What Next is told: "push" adds a step for Back, "replace" does not. */
async function redirected(run: () => Promise<unknown>): Promise<string> {
  const { digest } = await run().then(() => assert.fail("no redirect"), (e: { digest: string }) => e);
  const [, how, address] = digest.split(";");
  return `${how} ${address}`;
}

/** A chef presses a button on the page `from`, and the action goes to `to`. */
async function press(from: string | null, to: string): Promise<string> {
  const { goTo } = await import("@/lib/go-to");
  const { requireAuth } = await import("@/lib/permissions");
  login.session = { user: { id: "1", kind: "chef", roles: ["chef"] } };
  request = Promise.resolve(new Headers(from === null ? {} : { referer: `https://app.test.invalid${from}` }));
  return redirected(async () => {
    await requireAuth();
    goTo(to);
  });
}

test("the menu, the badges and the kept pages are refreshed with the page itself", async () => {
  assert.equal(await press("/chef/open", "/chef/shifts?ok=taken"), "push /chef/shifts?ok=taken");
  assert.equal(refreshed, 1);
});

test("the same answer again scrolls up to it and adds no step for Back", async () => {
  const saved = "/chef/profile?ok=saved";
  assert.equal(await press("/chef/profile", saved), `push ${saved}`);
  assert.equal(await press(saved, saved), `replace ${saved}&again=1`);
  assert.equal(await press(`${saved}&again=1`, saved), `replace ${saved}`);
  assert.equal(await press("/chef/profile", "/chef/profile"), "replace /chef/profile?again=1");
  assert.equal(await press("/chef/profile?again=1", "/chef/profile"), "replace /chef/profile");
  assert.equal(await press("/chef/availability", "/chef/availability#week"), "replace /chef/availability?again=1#week");
});

test("another page, another answer or an unknown page to come from changes nothing", async () => {
  assert.equal(await press("/chef/profile?ok=saved", "/chef/profile?err=iban"), "push /chef/profile?err=iban");
  assert.equal(await press("/chef/profile?ok=saved", "/chef?ok=saved"), "push /chef?ok=saved");
  assert.equal(await press(null, "/chef/profile?ok=saved"), "push /chef/profile?ok=saved");
  const { stepFrom } = await import("@/lib/go-to");
  assert.deepEqual(stepFrom("not an address", "/chef"), ["/chef", "push"]);
  const elsewhere = "https://elsewhere.test.invalid/chef";
  assert.deepEqual(stepFrom("https://app.test.invalid/chef", elsewhere), [elsewhere, "push"]);
});

test("a check that refuses refreshes in an action, and also works while a page is drawn", async () => {
  const { requireAuth } = await import("@/lib/permissions");
  request = Promise.resolve(new Headers());
  assert.match(await redirected(() => requireAuth("/chef")), /\/login\?next=%2Fchef$/);
  assert.equal(refreshed, 1);
  drawing = true;
  assert.match(await redirected(() => requireAuth("/chef")), /\/login\?next=%2Fchef$/);
  assert.equal(refreshed, 1);
});
