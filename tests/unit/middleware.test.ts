/** What the middleware lets through without a login, and before the setup is done. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { NextRequest } from "next/server";

import { stubModule } from "../_support/preload";

stubModule("@/lib/auth", { auth: (handler: unknown) => handler });

type Middleware = (request: NextRequest & { auth: unknown }) => Promise<Response>;

test("looking along as somebody closes what cannot be undone, only for whoever started it", async () => {
  const run = (await import("@/middleware")).default as unknown as Middleware;
  const post = async (id: string, cookie: string) => {
    const user = { id, kind: "internal", roles: ["super_admin"], hasPassword: true, totpEnabled: true };
    const request = new NextRequest("https://app.test.invalid/admin/business/invoices", { method: "POST", headers: { cookie } });
    return (await run(Object.assign(request, { auth: { user } }))).status;
  };
  const cookie = "cs_impersonate_target=chef; cs_impersonate_actor=admin";
  assert.equal(await post("admin", cookie), 403);
  assert.equal(await post("next", cookie), 200);
  assert.equal(await post("admin", ""), 200);
});

/** Where a visit ends up: another path, or `null` when the page opens. */
async function sentTo(path: string, user: object | null): Promise<string | null> {
  const run = (await import("@/middleware")).default as unknown as Middleware;
  const request = Object.assign(new NextRequest(`https://app.test.invalid${path}`), {
    auth: user && { user },
  });
  const location = (await run(request)).headers.get("location");
  return location && new URL(location).pathname;
}

test("calendar apps reach the feeds without a login, and nothing else", async () => {
  assert.equal(await sentTo("/chef/calendar.ics", null), null);
  assert.equal(await sentTo("/client/calendar.ics", null), null);
  assert.equal(await sentTo("/admin/business/calendar.ics", null), null);
  assert.equal(await sentTo("/chef/shifts/calendar.ics", null), "/login");
  assert.equal(await sentTo("/admin/business/chefs/calendar.ics", null), "/login");
});

test("a public page is no portal, even when its address starts with the same letters", async () => {
  for (const path of ["/chef-inhuren", "/chef-inhuren-hotel-amsterdam", "/clienten", "/administratie"]) {
    assert.equal(await sentTo(path, null), null, path);
  }
  for (const path of ["/chef", "/chef/hours", "/client", "/client/week", "/admin", "/admin/system"]) {
    assert.equal(await sentTo(path, null), "/login", path);
  }
});

test("a chef can read the public pages and not the other portals", async () => {
  const chef = { kind: "chef", roles: ["chef"] };
  assert.equal(await sentTo("/clienten", chef), null);
  assert.notEqual(await sentTo("/client", chef), null);
  assert.notEqual(await sentTo("/admin/system", chef), null);
});

test("a colleague without 2FA only reaches the setup; a chef has none", async () => {
  const colleague = { kind: "internal", roles: ["owner"], hasPassword: true, totpEnabled: false };
  assert.equal(await sentTo("/admin/business", colleague), "/admin/account/setup");
  assert.equal(await sentTo("/admin/account/setup/2fa", colleague), null);
  assert.equal(await sentTo("/admin/business", { ...colleague, totpEnabled: true }), null);
  assert.equal(await sentTo("/chef", { kind: "chef", roles: ["chef"] }), null);
});
