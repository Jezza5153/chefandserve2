/** The smaller forms of both portals: a button says that it is busy, and a connection that drops costs nobody a text. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import * as React from "react";
import * as ReactDOM from "react-dom";

import type { chefs, clients } from "@/lib/db/schema";
import type { FieldDTO } from "@/lib/forms/types";

import { useDatabase } from "../_support/db";
import { makeClient, makeShift, signIn } from "../_support/factories";
import { cookieJar, stubModule } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";

type Wrong = Record<string, string>;
/** A form that is on its way, the field that somebody opened, and what was wrong. There is no browser here to press in. */
const screen: { sending: boolean; open: string | null; wrong: Wrong | null } = { sending: false, open: null, wrong: null };
const isEmpty = (first: unknown) => JSON.stringify(first) === "{}";
stubModule("react", {
  ...React,
  useState: (first: unknown) => React.useState((first === null && screen.open) || (isEmpty(first) && screen.wrong) || first),
  useTransition: () => [screen.sending, () => {}],
});
stubModule("react-dom", { ...ReactDOM, useFormStatus: () => ({ pending: screen.sending }) });
// `AnswerForm` keeps what was typed and says that there was no answer: see answer-form.test.tsx.
stubModule("@/components/forms/AnswerForm", {
  AnswerForm: ({ children }: { children: React.ReactNode }) => <form data-keeps="typed">{children}</form>,
});

useDatabase();
let flags: Record<string, unknown> = {};
afterEach(() => {
  Object.assign(screen, { sending: false, open: null, wrong: null });
  for (const name of ["BOARD_ENABLED", "I18N_ENABLED"]) delete flags[name];
  cookieJar.clear();
});
const turnOn = async (name: string) => {
  flags = (await import("@/lib/env")).env as Record<string, unknown>;
  flags[name] = "true";
};

type Load = () => Promise<React.ReactNode>;
const load = (page: Promise<{ default: unknown }>): Load => async () =>
  ((await page).default as (props: object) => Promise<React.ReactNode>)({ searchParams: Promise.resolve({}), params: Promise.resolve({}) });

const asChef = async (v: Partial<typeof chefs.$inferInsert> = {}) => (await chefLogin(v)).chef;
async function asClient(v: Partial<typeof clients.$inferInsert> = {}) {
  const user = await signIn({ user: { kind: "client" } });
  return { user, client: await makeClient({ userId: user.id, ...v }) };
}
const bell = async (userId: string) => {
  const { createNotification } = await import("@/lib/integrations");
  await createNotification({ userId, type: "chef_request", title: "Er is nieuws" });
};

/** Every screen with the buttons on it that send something. */
const screens: Record<string, () => Promise<{ page: Load; buttons: number; open?: string; english?: true }>> = {
  "the calendar of a chef": async () => {
    await asChef();
    return { page: load(import("@/app/(chef)/chef/calendar/page")), buttons: 1, english: true };
  },
  "the board": async () => {
    await turnOn("BOARD_ENABLED");
    await asChef();
    const { db } = await import("@/lib/db/client");
    const { boardPosts } = await import("@/lib/db/schema");
    await db.insert(boardPosts).values({ body: "Fijne week" });
    return { page: load(import("@/app/(chef)/chef/board/page")), buttons: 5, english: true };
  },
  "the profile of a chef": async () => {
    await asChef();
    return { page: load(import("@/app/(chef)/chef/profile/page")), buttons: 2, open: "fullName", english: true };
  },
  "what the CV of a chef adds": async () => {
    const chef = await asChef();
    const { db } = await import("@/lib/db/client");
    const { profileSuggestions } = await import("@/lib/db/schema");
    await db.insert(profileSuggestions).values({
      chefId: chef.id, field: "yearsExperience", fieldClass: "safe", currentValue: 2, proposedValue: 9, source: "cv",
    });
    return { page: load(import("@/app/(chef)/chef/profile/compleet/page")), buttons: 2, english: true };
  },
  "the days of a chef": async () => {
    await asChef();
    return { page: load(import("@/app/(chef)/chef/availability/page")), buttons: 7, english: true };
  },
  "the calendar of a client": async () => {
    await asClient();
    return { page: load(import("@/app/(client)/client/calendar/page")), buttons: 1 };
  },
  "the profile of a client": async () => {
    await asClient();
    return { page: load(import("@/app/(client)/client/profile/page")), buttons: 2, open: "companyName" };
  },
  "the fixed shifts of a client": async () => {
    const { client } = await asClient();
    const { db } = await import("@/lib/db/client");
    const { shiftTemplates } = await import("@/lib/db/schema");
    await db.insert(shiftTemplates).values({
      clientId: client.id, roleNeeded: "sous_chef", dayOfWeek: 1, startsAtTime: "10:00", endsAtTime: "18:00",
    });
    return { page: load(import("@/app/(client)/client/templates/page")), buttons: 1 };
  },
  "the messages of a client": async () => {
    await bell((await asClient()).user.id);
    return { page: load(import("@/app/(client)/client/notifications/page")), buttons: 3 };
  },
  "the messages of a chef": async () => {
    await bell((await chefLogin()).user.id);
    return { page: load(import("@/app/(chef)/chef/notifications/page")), buttons: 2 };
  },
};

const senders = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)]
    .filter(([, attributes]) => !/type="button"/.test(attributes!))
    .map(([, attributes, text]) => `${/disabled=""/.test(attributes!) ? "off" : "on"} ${words(text!).trim()}`);

for (const [name, make] of Object.entries(screens)) {
  test(`${name}: every button that sends something says that it is busy, and cannot be pressed again`, async () => {
    const { LocaleProvider } = await import("@/lib/i18n/LocaleProvider");
    const { page, buttons, open = null, english } = await make();
    const during = async (locale: "nl" | "en") => {
      Object.assign(screen, { sending: true, open });
      return senders(await show(<LocaleProvider locale={locale}>{await page()}</LocaleProvider>));
    };
    screen.open = open;
    const before = senders(await show(await page()));
    assert.equal(before.length, buttons, before.join(", "));
    assert.ok(before.every((button) => /^on [^…]+$/.test(button)), before.join(", "));
    assert.deepEqual(await during("nl"), Array(buttons).fill("off Even geduld…"));

    if (!english) return;
    await turnOn("I18N_ENABLED");
    cookieJar.set("cs_locale", "en");
    assert.deepEqual(await during("en"), Array(buttons).fill("off One moment…"));
  });
}

test("both buttons under the onboarding say that they are busy", async () => {
  const empty = {
    form: { id: "f", slug: "f", title: "Onboarding", description: null, version: 1, sections: [] },
    initial: {}, submitted: false, r2Configured: false,
  };
  const { OnboardingWizard: Chef } = await import("@/app/(chef)/chef/onboarding/OnboardingWizard");
  const { OnboardingWizard: Client } = await import("@/app/(client)/client/onboarding/OnboardingWizard");
  const texts = async (form: React.ReactNode) =>
    [...(await show(form)).matchAll(/<button[^>]*disabled=""[^>]*>(.*?)<\/button>/gs)].map((m) => m[1]);
  screen.sending = true;
  assert.deepEqual(await texts(<Chef {...empty} />), ["Bezig…", "Bezig…"]);
  assert.deepEqual(await texts(<Chef {...empty} locale="en" />), ["One moment…", "One moment…"]);
  assert.deepEqual(await texts(<Client {...empty} />), ["Bezig…", "Bezig…"]);
});

test("under a field of the onboarding stands what is wrong with it, in the language of the chef", async () => {
  const { OnboardingWizard } = await import("@/app/(chef)/chef/onboarding/OnboardingWizard");
  const { validateField } = await import("@/lib/forms/validation");
  const bsn: FieldDTO = {
    id: "b", key: "bsn", kind: "system", systemKey: null, type: "bsn", label: "BSN", helpText: null, placeholder: null, required: true,
    isVisible: true, isSensitive: true, options: null, validation: null, documentType: null,
  };
  const form = { id: "f", slug: "f", title: "Onboarding", description: null, version: 1, sections: [{ id: "s", title: "ID", description: null, fields: [bsn] }] };
  screen.wrong = { bsn: validateField(bsn, "1")! };
  const says = async (locale: "nl" | "en") =>
    words(await show(<OnboardingWizard form={form} initial={{}} submitted={false} r2Configured={false} locale={locale} />));
  assert.ok((await says("nl")).includes(screen.wrong.bsn!));
  assert.match(await says("en"), /This BSN is not valid\. Check the digits\./);
});

const written: Record<string, () => Promise<{ page: Load; open?: string }>> = {
  "the profile of a chef": screens["the profile of a chef"]!,
  "the days of a chef": screens["the days of a chef"]!,
  "the profile of a client": screens["the profile of a client"]!,
  "the fixed shifts of a client": screens["the fixed shifts of a client"]!,
  "a question of a chef about privacy": async () => {
    await asChef();
    return { page: load(import("@/app/(chef)/chef/privacy/page")) };
  },
  "a question of a client about privacy": async () => {
    await asClient();
    return { page: load(import("@/app/(client)/client/privacy/page")) };
  },
  "a request that a client takes back": async () => {
    const { client } = await asClient();
    const { db } = await import("@/lib/db/client");
    const { clientSubmissions } = await import("@/lib/db/schema");
    await db.insert(clientSubmissions).values({ externalId: "portal-1", source: "client_portal", clientId: client.id, rawPayload: {} });
    return { page: load(import("@/app/(client)/client/requests/page")) };
  },
};
for (const [name, make] of Object.entries(written)) {
  test(`${name}: what was typed stays when the connection drops`, async () => {
    const { page, open = null } = await make();
    screen.open = open;
    const forms = [...(await show(await page())).matchAll(/<form([^>]*)>(.*?)<\/form>/gs)].filter(([, , inside]) => /<textarea/.test(inside!));
    assert.ok(forms.length > 0);
    for (const [, attributes, inside] of forms) assert.match(attributes!, /data-keeps/, words(inside!));
  });
}

test("a client reads that a change was made, in the words of the mail about it", async () => {
  const { client } = await asClient();
  const { db } = await import("@/lib/db/client");
  const { clientShiftChangeRequests } = await import("@/lib/db/schema");
  const { ClientChangeRequestOutcomeKlantEmail } = await import("@/emails/ClientChangeRequestOutcomeKlantEmail");
  const read = async (kind: "change" | "cancel", outcome: "approved" | "rejected") => {
    await db.delete(clientShiftChangeRequests);
    const shift = await makeShift({ clientId: client.id });
    await db.insert(clientShiftChangeRequests).values({ shiftId: shift.id, clientId: client.id, kind, reason: "Een uur later", status: outcome });
    const mail = await show(
      <ClientChangeRequestOutcomeKlantEmail companyName="Hotel Zee" kind={kind} outcome={outcome} shiftWhen="" shiftRole="" shiftUrl="" />,
    );
    return { page: words(await show(await load(import("@/app/(client)/client/requests/page"))())), mail: words(mail) };
  };
  const made = await read("change", "approved");
  assert.match(made.page, /Een uur later.*Doorgevoerd/);
  assert.doesNotMatch(made.page, /wij passen het aan/i);
  assert.match(made.mail, /Uw wijziging is doorgevoerd/);
  assert.match((await read("change", "rejected")).page, /Een uur later.*Niet doorgevoerd/);
  assert.match((await read("cancel", "approved")).page, /Een uur later.*Geannuleerd/);
});
