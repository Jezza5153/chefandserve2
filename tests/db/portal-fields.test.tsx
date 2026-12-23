/** The fields of both portals and the login pages on a phone: large enough to read without zooming, and to tap. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { browser } from "./_react";
import postcss from "postcss";
import type { ReactNode } from "react";
import tailwind from "tailwindcss";

import ForgotPasswordPage from "@/app/(auth)/login/forgot-password/page";
import LostTwoFAPage from "@/app/(auth)/login/lost-2fa/page";
import LoginPage from "@/app/(auth)/login/page";
import Recover2FAPage from "@/app/(auth)/recover/2fa/page";
import RecoverPasswordPage from "@/app/(auth)/recover/password/page";
import DeclaratiesPage from "@/app/(chef)/chef/declaraties/page";
import { ChefDocUploader } from "@/app/(chef)/chef/documenten/ChefDocUploader";
import FacturenPage from "@/app/(chef)/chef/facturen/page";
import ChefHoursPage from "@/app/(chef)/chef/hours/[placementId]/page";
import { MoneyCalculator } from "@/app/(chef)/chef/money/MoneyCalculator";
import { OnboardingWizard as ChefOnboarding } from "@/app/(chef)/chef/onboarding/OnboardingWizard";
import { RequestChangeFormSection } from "@/app/(chef)/chef/profile/RequestChangeFormSection";
import { OnboardingWizard as ClientOnboarding } from "@/app/(client)/client/onboarding/OnboardingWizard";
import { ClientProfileForm } from "@/app/(client)/client/profile/ClientProfileForm";
import { ClientRequestChangeFormSection } from "@/app/(client)/client/profile/ClientRequestChangeFormSection";
import ClientRequestPage from "@/app/(client)/client/request/page";
import { AssistantChat } from "@/components/ai/AssistantChat";
import { getMoneyAssumptions } from "@/lib/business-settings";
import type { FormDTO } from "@/lib/forms/types";
import { createIntent } from "@/lib/recovery-intents";

import tailwindConfig from "../../tailwind.config";
import { useDatabase } from "../_support/db";
import { makeClient, makeUser, signIn } from "../_support/factories";
import { chefLogin, show } from "./_chef-portal";
import { makeWorkedJob } from "./_hours";

useDatabase();

const query = (q = {}) => ({ searchParams: Promise.resolve(q) }) as never;
const never = async () => ({ ok: false as const, error: "" });
const refused = async () => null;

type Look = Record<string, string>;

/** Per class what it does on a phone, from Tailwind's own CSS. Rules for wider screens are left out. */
async function phoneStyle(html: string): Promise<(classes: string) => Look> {
  const { root } = await postcss([tailwind({ ...tailwindConfig, content: [{ raw: html }] })]).process(
    "@tailwind utilities",
    { from: undefined },
  );
  const rules: { name: string; look: Look }[] = [];
  root.each((node) => {
    if (node.type !== "rule") return;
    const look: Look = {};
    node.walkDecls((d) => void (look[d.prop] = d.value));
    rules.push({ name: node.selector.replace(/\\/g, "").slice(1), look });
  });
  return (classes) => {
    const own = classes.split(/\s+/);
    return Object.assign({}, ...rules.filter((r) => own.includes(r.name)).map((r) => r.look));
  };
}

const pixels = (value: string | undefined) => (value?.endsWith("rem") ? parseFloat(value) * 16 : parseFloat(value ?? "0"));

/** The size of the letters and the height of every field somebody types in or chooses from. */
async function fields(html: string) {
  const style = await phoneStyle(html);
  const letters = [{ size: 16, line: 24 }]; // What the page itself has.
  const found: { name: string; size: number; height: number }[] = [];
  for (const [tag, close, kind, attributes] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>/g)) {
    if (close) {
      letters.pop();
      continue;
    }
    const look = style(/ class="([^"]*)"/.exec(attributes!)?.[1] ?? "");
    const { size, line } = letters.at(-1)!;
    const own = {
      size: look["font-size"] ? pixels(look["font-size"]) : size,
      line: look["line-height"]?.endsWith("rem") ? pixels(look["line-height"]) : line,
    };
    const field = /^(input|select|textarea)$/.test(kind!) && !/type="(hidden|checkbox|radio|file)"/.test(attributes!);
    if (field) {
      const around = pixels(look["padding-top"]) + pixels(look["padding-bottom"]) + 2 * pixels(look["border-width"]);
      const name = / (?:name|type|placeholder)="([^"]*)"/.exec(attributes!)?.[1] ?? kind!;
      found.push({ name, size: own.size, height: Math.max(own.line + around, pixels(look["min-height"])) });
    }
    if (!/^(input|br|img|hr|link|meta|path|circle|line|rect)$/.test(kind!)) letters.push(own);
  }
  return found;
}

/** Every field of this screen is fine, and there are at least `least` of them. */
async function check(name: string, screen: ReactNode, least: number, path = "/chef") {
  const found = await fields(await show(screen, path));
  assert.ok(found.length >= least, `${name}: ${found.length} fields`);
  assert.deepEqual(found.filter((f) => f.size < 16 || f.height < 44), [], name);
}

/** One field of every kind an onboarding form can have. */
const wizard = {
  form: {
    id: "f", slug: "f", title: "Onboarding", description: null, version: 1,
    sections: [{
      id: "s", title: "Gegevens", description: null,
      fields: (["text", "textarea", "email", "phone", "number", "date", "select", "iban", "bsn", "postcode"] as const).map((type) => ({
        id: type, key: type, kind: "custom", systemKey: null, type, label: type, helpText: null, placeholder: null,
        required: false, isVisible: true, isSensitive: false, options: [{ value: "a", label: "A" }], validation: null, documentType: null,
      })),
    }],
  } satisfies FormDTO,
  initial: {}, submitted: false, r2Configured: false,
};

test("the chef's forms", async () => {
  await chefLogin({ employmentType: "zzp" });
  await check("invoices", await FacturenPage(query()), 5);
  await check("declarations", await DeclaratiesPage(query()), 5);
  await check("documents", <ChefDocUploader requestUpload={never} />, 1);
  await check("calculator", <MoneyCalculator assumptions={await getMoneyAssumptions()} />, 2);
  await check("onboarding", <ChefOnboarding {...wizard} />, 10);
});

test("the note a chef writes after the shift", async () => {
  const job = await makeWorkedJob({ status: "submitted" });
  await job.asChef();
  const page = await ChefHoursPage({ params: Promise.resolve({ placementId: job.placement.id }), searchParams: Promise.resolve({}) });
  await check("hours", page, 1);
});

test("the client's forms", async () => {
  const client = await makeClient({ userId: (await signIn({ user: { kind: "client" } })).id });
  await check("request", await ClientRequestPage(query()), 9, "/client/request");
  await check("profile", <ClientProfileForm client={client} saveAction={() => {}} />, 8, "/client/profile");
  await check("onboarding", <ClientOnboarding {...wizard} />, 10, "/client/onboarding");
});

test("the forms that open after a tap, in both profiles", async (t) => {
  t.after(() => void (browser.open = null));
  const chef = { fullName: "Chef", email: null, vakniveau: null, hourlyRateMinCents: null, hourlyRateMaxCents: null };
  for (const [field, least] of [["fullName", 2], ["email", 2], ["vakniveau", 2], ["hourlyRate", 3]] as const) {
    browser.open = field;
    await check(`chef ${field}`, <RequestChangeFormSection chef={chef} requestAction={refused} />, least);
  }
  const client = { companyName: "Hotel", kvk: null, btw: null, paymentTermsDays: null, billingAddress: null, authEmail: null };
  for (const field of ["companyName", "kvk", "paymentTermsDays", "billingAddress", "authEmail"]) {
    browser.open = field;
    await check(`client ${field}`, <ClientRequestChangeFormSection client={client} requestAction={() => {}} />, 2, "/client/profile");
  }
});

test("the assistant's question", async () => {
  await check("assistant", <AssistantChat />, 1);
});

test("the login pages", async () => {
  const user = await makeUser({ status: "active", totpEnabled: true });
  await check("login", await LoginPage(query()), 1, "/login");
  await check("forgotten password", await ForgotPasswordPage(query()), 1, "/login/forgot-password");
  await check("lost code", await LostTwoFAPage(query()), 1, "/login/lost-2fa");
  await check("new code", await Recover2FAPage(query({ token: await createIntent(user.id, "totp") })), 1, "/recover/2fa");
  await check("new password", await RecoverPasswordPage(query({ token: await createIntent(user.id, "password") })), 3, "/recover/password");
});
