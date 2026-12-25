/** The way to a person: the office's number where a client or a login gets stuck, and on the error pages. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { browser } from "./_react";
import type { ReactNode } from "react";

import ForgotPasswordPage from "@/app/(auth)/login/forgot-password/page";
import LostTwoFAPage from "@/app/(auth)/login/lost-2fa/page";
import LoginPage from "@/app/(auth)/login/page";
import Recover2FAPage from "@/app/(auth)/recover/2fa/page";
import RecoverPasswordPage from "@/app/(auth)/recover/password/page";
import VerifyPage from "@/app/(auth)/verify/page";
import ClientError from "@/app/(client)/client/error";
import ClientLoading from "@/app/(client)/client/loading";
import ClientRequestPage from "@/app/(client)/client/request/page";
import ClientLayout from "@/app/(client)/layout";
import SiteError from "@/app/error";
import { CallOffice } from "@/components/CallOffice";
import { createIntent } from "@/lib/recovery-intents";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";
import { actionOn, form } from "./_hours";

useDatabase();

const query = (q = {}) => ({ searchParams: Promise.resolve(q) }) as never;
const clientLogin = async () => makeClient({ userId: (await signIn({ user: { kind: "client" } })).id });

/** How often the number stands on a page as something to tap. */
const calls = (html: string) => html.split(`href="tel:${site.phone}"`).length - 1;

test("the number can be tapped and read, and without a number there is the mail", async () => {
  const html = await show(<CallOffice />);
  assert.equal(calls(html), 1);
  assert.equal(words(html).trim(), `Bel ${site.phoneDisplay}`);
  assert.equal(words(await show(<CallOffice locale="en" />)).trim(), `Call ${site.phoneDisplay}`);
  const mail = await show(<CallOffice phone={null} />);
  assert.ok(mail.includes(`href="mailto:${site.email}"`));
  assert.equal(words(mail).trim(), `Mail ${site.email}`);
});

test("a client finds the number under every page, and where the request says to call", async () => {
  await clientLogin();
  assert.equal(calls(await show(await ClientLayout({ children: <p>Pagina</p> }), "/client")), 1);
  assert.equal(calls(await show(await ClientRequestPage(query()), "/client/request")), 1);
  assert.equal(calls(await show(await ClientRequestPage(query({ ok: "1" })), "/client/request")), 1);
});

test("whoever cannot log in finds the number on every page of the way", async () => {
  const { id } = await makeUser({ status: "active", totpEnabled: true });
  const pages: Record<string, ReactNode> = {
    login: await LoginPage(query()),
    "wrong login": await LoginPage(query({ error: "Verification" })),
    "forgotten password": await ForgotPasswordPage(query()),
    "lost code": await LostTwoFAPage(query()),
    "mail is on its way": await VerifyPage(query({ email: "iemand@test.invalid" })),
    "new code": await Recover2FAPage(query({ token: await createIntent(id, "totp") })),
    "new code, old link": await Recover2FAPage(query({ token: "oud" })),
    "new password": await RecoverPasswordPage(query({ token: await createIntent(id, "password") })),
    "new password, old link": await RecoverPasswordPage(query({ token: "oud" })),
  };
  for (const [name, page] of Object.entries(pages)) assert.equal(calls(await show(page, "/login")), 1, name);
});

test("a stranger sees the same after a known and an unknown address", async () => {
  await makeUser({ email: "known@test.invalid", status: "active", passwordHash: "x", totpEnabled: true });
  for (const page of [await ForgotPasswordPage(query()), await LostTwoFAPage(query())]) {
    const seen = await Promise.all(
      ["known@test.invalid", "other@test.invalid"].map(async (email) => {
        const to = await redirectOf(actionOn(page, "submit")(form({ email })));
        const { pathname, searchParams } = new URL(to, "https://app.test.invalid");
        assert.equal(pathname, "/verify");
        return words(await show(await VerifyPage(query(Object.fromEntries(searchParams))), "/verify")).replace(email, "…");
      }),
    );
    assert.equal(seen[0], seen[1]);
  }
});

const failure = {
  error: Object.assign(new Error('select "iban" from chefs failed for Jansen'), { digest: "2811093547" }),
  reset: () => {},
};

test("a page that fails says so in plain words, with the number and the code for the office", async () => {
  for (const [page, path, home] of [
    [<ClientError key="c" {...failure} />, "/client/invoices", "/client"],
    [<SiteError key="s" {...failure} />, "/horecapersoneel", "/"],
    [<SiteError key="l" {...failure} />, "/login", "/"],
    [<SiteError key="h" {...failure} />, "/chef/shifts", "/chef"],
    [<SiteError key="a" {...failure} />, "/admin/business", "/admin"],
    // A page of the site that only begins like a portal.
    [<SiteError key="p" {...failure} />, "/chefs", "/"],
  ] as const) {
    const html = await show(page, path);
    const text = words(html);
    assert.equal(calls(html), 1, path);
    assert.match(text, /Er ging iets mis aan onze kant .*Probeer opnieuw/, path);
    assert.match(text, /Meldcode voor kantoor: 2811093547/, path);
    assert.ok(html.includes(`href="${home}"`), path);
    assert.doesNotMatch(html, /iban|select|Jansen/i, path);
  }
  // On the first page itself there is no way back to it.
  assert.ok(!(await show(<ClientError {...failure} />, "/client")).includes('href="/client"'));
});

test("a chef who chose English reads the error page in English, and nobody else does", async (t) => {
  t.after(() => void (browser.cookies = null));
  browser.cookies = "a=1; cs_locale=en; b=2";
  const chef = await show(<SiteError {...failure} />, "/chef/shifts");
  assert.match(words(chef), /Something went wrong on our side .*Try again .*Call \+31/);
  assert.match(chef, /lang="en"/);
  assert.match(words(await show(<SiteError {...failure} />, "/client")), /Er ging iets mis/);
  browser.cookies = "a=1";
  assert.match(words(await show(<SiteError {...failure} />, "/chef/shifts")), /Er ging iets mis/);
});

test("while a page of the client loads, the screen says so", async () => {
  const html = await show(<ClientLoading />, "/client/shifts");
  assert.match(html, /role="status"/);
  assert.match(words(html), /Even geduld/);
});
