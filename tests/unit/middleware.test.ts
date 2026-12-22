/** What the middleware lets through without a login, and before the setup is done. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { NextRequest } from "next/server";

import { stubModule } from "../_support/preload";

stubModule("@/lib/auth", { auth: (handler: unknown) => handler });

type Middleware = (request: NextRequest & { auth: unknown }) => Promise<Response>;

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

test("a colleague without 2FA only reaches the setup; a chef has none", async () => {
  const colleague = { kind: "internal", roles: ["owner"], hasPassword: true, totpEnabled: false };
  assert.equal(await sentTo("/admin/business", colleague), "/admin/account/setup");
  assert.equal(await sentTo("/admin/account/setup/2fa", colleague), null);
  assert.equal(await sentTo("/admin/business", { ...colleague, totpEnabled: true }), null);
  assert.equal(await sentTo("/chef", { kind: "chef", roles: ["chef"] }), null);
});
