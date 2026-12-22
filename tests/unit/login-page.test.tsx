/** What the login page says and where it sends people who are logged in. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import LoginPage from "@/app/(auth)/login/page";
import { safeNextPath } from "@/lib/safe-next";

import { redirectOf } from "../_support/factories";
import { login } from "../_support/preload";

afterEach(() => void (login.session = null));

const page = async (params: Record<string, string>) =>
  renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params) }));

test("an expired or used login link says so and offers a new one", async () => {
  const html = await page({ error: "Verification" });
  assert.match(html, /verlopen of al gebruikt/);
  assert.match(html, /Stuur een nieuwe inloglink/);
});

test("a visit without a problem shows no message", async () => {
  assert.doesNotMatch(await page({}), /role="alert"/);
});

test("after too many tries the page says how long to wait and what else works", async () => {
  const html = await page({ error: "paused", retry: "120" });
  assert.match(html, /over 2 minuten opnieuw/);
  assert.match(html, /inloglink/);
  assert.match(await page({ error: "paused", retry: "30" }), /over één minuut opnieuw/);
  assert.match(await page({ error: "too-many", retry: "x" }), /over enkele minuten opnieuw/);
});

test("a code the page does not know still gives a message", async () => {
  assert.match(await page({ error: "AccessDenied" }), /niet gelukt/);
});

test("someone who is logged in goes to the page they asked for, only on this site", async () => {
  login.session = { user: { id: "u", kind: "chef", roles: ["chef"] } };
  const goesTo = (next: string) => redirectOf(page({ next }));
  assert.equal(await goesTo("/chef/shifts/1?tab=uren#top"), "/chef/shifts/1?tab=uren#top");
  assert.equal(await goesTo("//other.invalid/login"), "/chef");
});

test("only a path on this site is accepted", () => {
  for (const bad of [
    "//other.invalid",
    "/\\other.invalid",
    "/\t/other.invalid",
    "/\n//other.invalid",
    "/.//other.invalid",
    "/x/..//other.invalid",
    "https://other.invalid",
    "javascript:alert(1)",
    "other.invalid",
    "",
    undefined,
    null,
    ["/chef", "/admin"],
  ]) {
    assert.equal(safeNextPath(bad, "/start"), "/start", String(bad));
  }
  assert.equal(safeNextPath("/admin/business?week=2026-W52", "/start"), "/admin/business?week=2026-W52");
});
