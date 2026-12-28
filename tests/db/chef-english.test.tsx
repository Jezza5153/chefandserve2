/** The onboarding, the page about a complete profile and the window for the agreement, for a chef who chose English. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";

import OnboardingPage from "@/app/(chef)/chef/onboarding/page";
import { requestOnboardingUpload } from "@/app/(chef)/chef/onboarding/actions";
import { formIn, problemIn } from "@/app/(chef)/chef/onboarding/form-in-words";
import { OnboardingWizard } from "@/app/(chef)/chef/onboarding/OnboardingWizard";
import ChefProfileCompleetPage from "@/app/(chef)/chef/profile/compleet/page";
import { neededToWork } from "@/lib/domain/missing-items";
import { RequestChangeFormSection } from "@/app/(chef)/chef/profile/RequestChangeFormSection";
import { AgreeAgain, ConsentWindow } from "@/components/ConsentGate";
import { db } from "@/lib/db/client";
import { chefDocuments, chefs, formFields, forms, formSections, profileChangeRequests, profileSuggestions } from "@/lib/db/schema";
import { getOnboardingReadiness } from "@/lib/domain/profile-completeness";
import { FIELD_LABELS } from "@/lib/domain/profile-data-requests";
import { env } from "@/lib/env";
import type { FieldDTO, FieldType, FormDTO, FormSubmitValue } from "@/lib/forms/types";
import { validateField, validateForm } from "@/lib/forms/validation";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";

import { useDatabase } from "../_support/db";
import { redirectOf } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";

useDatabase();
const flags = env as Record<string, unknown>;
beforeEach(() => void (flags.I18N_ENABLED = "true"));
afterEach(() => {
  delete flags.I18N_ENABLED;
  delete flags.DOCUMENT_REVIEW_REQUIRED;
  cookieJar.clear();
});
const inEnglish = () => cookieJar.set("cs_locale", "en");

const DUTCH = /\b(je|jij|jouw|een|het|de|van|niet|kantoor|profiel|vul|naar|bij|voor|gegevens|kies|verplicht|geldig|bewaar|akkoord)\b/i;
const reads = async (page: ReactNode) => words((await show(page)).replace(/<script>.*?<\/script>/gs, "")).replace(/&#x27;/g, "'").trim();

/* ---------- a complete profile ---------- */

test("the page about a complete profile has no Dutch on it, whatever stands there", async () => {
  const say = async () => reads(await ChefProfileCompleetPage());
  // Nothing sent in yet, and everything is missing.
  const { chef, user } = await chefLogin({ onboardingStatus: "in_progress", email: null });
  await db.insert(profileSuggestions).values([
    { chefId: chef.id, field: "vakniveau", fieldClass: "sensitive", currentValue: null, proposedValue: "keukenhulp", source: "cv" },
    { chefId: chef.id, field: "yearsExperience", fieldClass: "safe", currentValue: 2, proposedValue: 9, source: "cv" },
  ]);
  const dutch = await say();
  assert.match(dutch, /Hoe completer je profiel, hoe vaker we je kunnen voorstellen voor passende shifts\. Je profiel is nu 0% ?\(onbruikbaar\)/);
  assert.match(dutch, /Vakniveau en Uurtarief: vul je voorstel in onder ‘Aanpassen via verzoek’\. Het kantoor bevestigt het\./);
  assert.match(dutch, /Vakniveau Nu: — Voorstel: Keukenhulp Dit veld gaat eerst ter goedkeuring naar kantoor\./);
  assert.match(dutch, /Jaren ervaring Nu: 2 jaar Voorstel: 9 jaar Toevoegen Negeren/);
  inEnglish();
  const english = await say();
  assert.doesNotMatch(english, DUTCH);
  assert.match(english, /Your profile is now 0% ?\(not usable yet\)/);
  assert.match(english, /Copy of your ID.*Go to your onboarding/);
  assert.match(english, /Level and Hourly rate: send your proposal under ‘Change via request’/);
  assert.match(english, /Level Now: — Suggestion: Kitchen assistant.*Years of experience Now: 2 years Suggestion: 9 years Add Ignore/);

  // Sent in, a proposal with the office, and an ID that is being checked.
  flags.DOCUMENT_REVIEW_REQUIRED = "true";
  await db.insert(profileChangeRequests).values({ chefId: chef.id, field: "vakniveau", proposedValue: "commis", reason: "x" });
  await db.insert(chefDocuments).values(
    (["id_copy_front", "id_copy_back"] as const).map((type) => ({ chefId: chef.id, type, filename: `${type}.pdf`, r2Key: type, uploadedBy: user.id })),
  );
  await db.update(chefs).set({ onboardingStatus: "submitted", idExpiresAt: "2020-01-01" });
  const later = await say();
  assert.doesNotMatch(later, DUTCH);
  assert.match(later, /IBAN.*: the office fills this in\. (Call|Email) /);
  assert.match(later, /Level ?: your proposal is with the office/);
  assert.match(later, /We have received your ID/);
});

test("a chef reads what became of a proposal from the CV, in the own language", async () => {
  const { chef } = await chefLogin({ segments: ["hotel"] });
  const [segments, level, years] = await db
    .insert(profileSuggestions)
    .values([
      { chefId: chef.id, field: "segments", fieldClass: "safe", currentValue: ["hotel"], proposedValue: ["hotel", "fine_dining"], source: "cv" },
      { chefId: chef.id, field: "vakniveau", fieldClass: "sensitive", currentValue: null, proposedValue: "commis", source: "cv" },
      { chefId: chef.id, field: "yearsExperience", fieldClass: "safe", currentValue: 2, proposedValue: 9, source: "cv" },
    ])
    .returning();
  const page = await ChefProfileCompleetPage();
  assert.match(await reads(page), /Segmenten Nu: Hotel Voorstel: Hotel, Fine dining/);
  const press = async (button: "action" | "formAction", id: string) => {
    const form = new FormData();
    form.set("suggestionId", id);
    const action = button === "action" ? actionOf(page, { button: "" }) : actionOf(page, { prop: "formAction" });
    return redirectOf(action(form));
  };
  const after = async (address: string, locale: "nl" | "en") =>
    reads(
      <LocaleProvider locale={locale}>
        <SearchParamsContext.Provider value={new URLSearchParams(address.split("?")[1])}>{await ChefProfileCompleetPage()}</SearchParamsContext.Provider>
      </LocaleProvider>,
    );
  const steps: ["action" | "formAction", string, RegExp, RegExp][] = [
    ["action", segments!.id, /Het voorstel staat nu in je profiel\./, /The suggestion is now in your profile\./],
    ["action", level!.id, /Je voorstel ligt bij het kantoor\. Je krijgt een mail met de uitkomst\./, /Your proposal is with the office\. You will get an email/],
    ["formAction", years!.id, /Het voorstel is weg\. Er is niets aan je profiel veranderd\./, /The suggestion is gone\. Nothing in your profile has changed\./],
    // Pressed again on a page that was still open, with either button.
    ["action", segments!.id, /Er is niets veranderd: over dit voorstel was al beslist\./, /Nothing has changed: this suggestion was already decided on\./],
    ["formAction", segments!.id, /Er is niets veranderd: over dit voorstel was al beslist\./, /Nothing has changed: this suggestion was already decided on\./],
  ];
  for (const [button, id, dutch, english] of steps) {
    const address = await press(button, id);
    assert.match(await after(address, "nl"), dutch);
    assert.match(await after(address, "en"), english);
  }
  const [now] = await db.select().from(chefs);
  assert.deepEqual([now!.segments, now!.vakniveau, now!.yearsExperience], [["hotel", "fine_dining"], chef.vakniveau, chef.yearsExperience]);
});

test("what is needed to work has the same Dutch name on the page as in the mail that asks for it", () => {
  const { missingCritical } = getOnboardingReadiness({});
  assert.ok(missingCritical.length > 8);
  assert.deepEqual(neededToWork(missingCritical, "in_progress").page!.labels, missingCritical.map((key) => FIELD_LABELS[key]));
});

test("the level on the profile has an English name", async () => {
  const say = (locale: "nl" | "en") =>
    reads(
      <LocaleProvider locale={locale}>
        <RequestChangeFormSection
          chef={{ fullName: "Test Chef", email: null, vakniveau: "keukenhulp", hourlyRateMinCents: null, hourlyRateMaxCents: null }}
          requestAction={async () => null}
        />
      </LocaleProvider>,
    );
  assert.match(await say("nl"), /Keukenhulp/);
  const english = await say("en");
  assert.match(english, /Kitchen assistant/);
  assert.doesNotMatch(english, DUTCH);
});

/* ---------- the onboarding ---------- */

const field = (v: Partial<FieldDTO> & { key: string; type: FieldType; label: string }): FieldDTO => ({
  id: v.key, kind: "system", systemKey: null, helpText: null, placeholder: null, required: false, isVisible: true,
  isSensitive: false, options: null, validation: null, documentType: null, ...v,
});
const FORM: FormDTO = {
  id: "f", slug: "chef-onboarding", title: "Onboarding — jouw gegevens", version: 1,
  description:
    "Vul je gegevens in zodat we je correct kunnen inplannen en uitbetalen. Gevoelige gegevens (BSN, IBAN, ID) worden versleuteld opgeslagen.",
  sections: [
    {
      id: "a", title: "Identiteitsbewijs", description: null,
      fields: [
        field({ key: "bsn", type: "bsn", label: "BSN-nummer", required: true, isSensitive: true, helpText: "Je BSN staat op je ID-bewijs en loonstrook. Wordt versleuteld opgeslagen." }),
        field({ key: "id_type", type: "select", label: "Type ID-bewijs", required: true, options: [{ value: "passport", label: "Paspoort" }] }),
        field({ key: "transport", type: "boolean", label: "Heb je eigen vervoer?", required: true }),
        field({ key: "front", type: "file", label: "Kopie ID — voorkant", required: true }),
      ],
    },
  ],
};
const EMPTY = { bsn: { value: null, filled: true, filename: null } };

test("the onboarding is in English: the form of the office, the buttons, and what is already there", async () => {
  const wizard = (locale: "nl" | "en", submitted = false) =>
    reads(
      <LocaleProvider locale={locale}>
        <OnboardingWizard form={formIn(locale, FORM)} initial={EMPTY as never} submitted={submitted} r2Configured locale={locale} />
      </LocaleProvider>,
    );
  const dutch = await wizard("nl");
  for (const text of ["Voortgang verplichte velden", "BSN-nummer", "✓ Reeds ingevuld — laat leeg om te behouden.", "— Kies — Paspoort", "Ja Nee", "Bewaar concept Verstuur onboarding"]) {
    assert.ok(dutch.includes(text), `${text}: ${dutch}`);
  }
  assert.match(await wizard("nl", true), /✓ Je gegevens zijn ingediend Bedankt! Wil je iets aanpassen\?/);

  const english = await wizard("en");
  assert.doesNotMatch(english, DUTCH);
  for (const text of ["Onboarding — your details", "Already filled in", "— Choose — Passport", "Yes No", "Copy of ID — front", "Save draft Send onboarding"]) {
    assert.ok(english.includes(text), `${text}: ${english}`);
  }
  assert.doesNotMatch(await wizard("en", true), DUTCH);
});

test("the page gives the chosen language to the form, and a text the office wrote itself stays", async () => {
  await db.insert(forms).values({ id: "f", slug: "chef-onboarding", title: FORM.title, audience: "chef", status: "published", version: 1 });
  await db.insert(formSections).values({ id: "s", formId: "f", title: "Persoonsgegevens", sortOrder: 1 });
  await db.insert(formFields).values([
    { id: "x", formId: "f", sectionId: "s", key: "first_name", type: "text", label: "Voornaam", sortOrder: 1 },
    { id: "y", formId: "f", sectionId: "s", key: "shoes", type: "text", label: "Schoenmaat", sortOrder: 2 },
  ]);
  await chefLogin({ onboardingStatus: "in_progress" });
  assert.match(await reads(await OnboardingPage()), /Onboarding — jouw gegevens.*Persoonsgegevens Voornaam Schoenmaat/);
  inEnglish();
  assert.match(await reads(await OnboardingPage()), /Onboarding — your details.*Personal details First name Schoenmaat.*Send onboarding/);
});

test("everything that can be wrong with an answer is said in English too", () => {
  const wrong: [Partial<FieldDTO> & { type: FieldType }, FormSubmitValue][] = [
    [{ type: "text", required: true }, ""], [{ type: "checkbox", required: true }, false], [{ type: "email" }, "x"], [{ type: "bsn" }, "1"],
    [{ type: "iban" }, "x"], [{ type: "postcode" }, "x"], [{ type: "number" }, "x"], [{ type: "number", validation: { min: 2 } }, 1],
    [{ type: "number", validation: { max: 2 } }, 3], [{ type: "date" }, "x"], [{ type: "date", validation: { notFuture: true } }, "2999-01-01"],
    [{ type: "date", validation: { notPast: true } }, "2000-01-01"], [{ type: "select", options: [] }, "x"], [{ type: "multiselect", options: [] }, ["x"]],
    [{ type: "text", validation: { minLen: 3 } }, "x"], [{ type: "text", validation: { maxLen: 1 } }, "xxx"], [{ type: "text", validation: { pattern: "^y$" } }, "x"],
  ];
  const said = wrong.map(([v, value]) => validateField(field({ key: "k", label: "K", ...v }), value));
  said.push(validateForm([field({ key: "k", label: "K", type: "file", required: true })], {}).k!);
  for (const problem of said) {
    assert.ok(problem);
    assert.equal(problemIn("nl", problem), problem);
    assert.notEqual(problemIn("en", problem), problem);
    assert.doesNotMatch(problemIn("en", problem), DUTCH);
  }
  assert.equal(problemIn("en", said[7]!), "At least 2.");
  assert.equal(problemIn("en", said[14]!), "At least 3 characters.");
});

test("a file that cannot be sent is refused in the language of the chef", async () => {
  await chefLogin();
  const send = () => requestOnboardingUpload("x", { filename: "a.zip", mimeType: "application/zip", sizeBytes: 10 });
  assert.match(JSON.stringify(await send()), /Dit soort bestand kan niet/);
  inEnglish();
  const answer = JSON.stringify(await send());
  assert.match(answer, /"ok":false/);
  assert.doesNotMatch(answer, DUTCH);
});

/* ---------- the agreement ---------- */

test("the window for the agreement is in English for a chef who chose that, and says that the statement is Dutch", async () => {
  const ask = (locale: "nl" | "en", v: { enforce?: boolean; viewingAs?: boolean } = {}) =>
    reads(
      <LocaleProvider locale={locale}>
        <ConsentWindow enforce={v.enforce ?? false} viewingAs={v.viewingAs ?? false} privacyHref="/privacy-chef" acceptAction={async () => {}} />
      </LocaleProvider>,
    );
  assert.equal(
    await ask("nl"),
    "Voor we starten Gegevensgebruik akkoord Om je shifts, uren en betalingen goed te regelen verwerken we je gegevens — je naam, contactgegevens, beschikbaarheid, documenten en gewerkte uren. We gebruiken dit alleen voor Chef & Serve planning, communicatie en administratie. Wij verkopen je gegevens nooit aan derden. Akkoord en doorgaan Lees privacyverklaring Je kunt later altijd vragen welke gegevens we van je hebben — sommige administratie moeten we wettelijk bewaren. (later beslissen)",
  );
  for (const v of [{}, { enforce: true }, { viewingAs: true }]) assert.doesNotMatch(await ask("en", v), DUTCH);
  const again = (locale: "nl" | "en") => reads(<LocaleProvider locale={locale}><AgreeAgain open={() => {}} /></LocaleProvider>);
  assert.deepEqual([await again("nl"), await again("en")], ["Weer akkoord geven", "Agree again"]);
  assert.match(await ask("en"), /Agree and continue Read the privacy statement \(in Dutch\).*\(decide later\)/);
});
