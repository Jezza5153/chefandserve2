/**
 * The texts of the onboarding form live in the database, in Dutch: the office can change them there.
 * Here is the English of the standard form (`seed-forms.ts`) and of what `validation.ts` says about an
 * answer. A text that the office wrote itself is not known here and stays as it is.
 */
import type { Locale } from "@/lib/i18n/locales";
import type { FormDTO } from "@/lib/forms/types";

const FORM_IN_ENGLISH: Record<string, string> = {
  "Onboarding — jouw gegevens": "Onboarding — your details",
  "Vul je gegevens in zodat we je correct kunnen inplannen en uitbetalen. Gevoelige gegevens (BSN, IBAN, ID) worden versleuteld opgeslagen.":
    "Fill in your details so that we can plan you in and pay you correctly. Sensitive details (BSN, IBAN, ID) are stored encrypted.",

  Persoonsgegevens: "Personal details",
  Voornaam: "First name",
  Tussenvoegsel: "Name prefix (such as “van” or “de”)",
  Achternaam: "Last name",
  Voorletters: "Initials",
  Geboortedatum: "Date of birth",
  Geslacht: "Gender",
  Man: "Man",
  Vrouw: "Woman",
  Anders: "Other",
  "Zeg ik liever niet": "I'd rather not say",
  Nationaliteit: "Nationality",
  Nederlandse: "Dutch",
  "E-mailadres": "Email address",
  Telefoonnummer: "Phone number",

  Adres: "Address",
  Straat: "Street",
  Huisnummer: "House number",
  Postcode: "Postal code",
  Woonplaats: "City",
  Land: "Country",
  Nederland: "The Netherlands",

  Identiteitsbewijs: "Proof of identity",
  "BSN-nummer": "BSN (Dutch citizen service number)",
  "Je BSN staat op je ID-bewijs en loonstrook. Wordt versleuteld opgeslagen.":
    "Your BSN is on your ID and on your payslip. It is stored encrypted.",
  "Type ID-bewijs": "Type of ID",
  Paspoort: "Passport",
  "ID-kaart": "ID card",
  Verblijfsvergunning: "Residence permit",
  Documentnummer: "Document number",
  "Vervaldatum ID-bewijs": "Expiry date of your ID",
  "Kopie ID — voorkant": "Copy of ID — front",
  "Kopie ID — achterkant": "Copy of ID — back",
  "Uittreksel inschrijving gemeente": "Proof of registration with the municipality",
  "Alleen nodig als je niet in Nederland geboren bent.": "Only needed if you were not born in the Netherlands.",

  Bankgegevens: "Bank details",
  IBAN: "IBAN",
  "Naam rekeninghouder": "Name of the account holder",
  "Kopie bankpas": "Copy of your bank card",
  "Ter controle van je IBAN. Je mag het pasnummer afschermen.": "To check your IBAN. You may cover the card number.",

  "Loonheffing & pensioen": "Payroll tax & pension",
  "Loonheffingskorting toepassen?": "Apply the payroll tax credit (loonheffingskorting)?",
  "Pas dit maar bij één werkgever tegelijk toe.": "Apply this with one employer at a time only.",
  "Heb je de afgelopen 6 maanden rechtstreeks voor deze opdrachtgever gewerkt?":
    "Have you worked directly for this client in the past 6 months?",
  "Neem je al deel aan het StiPP-pensioenfonds?": "Are you already in the StiPP pension fund?",
  "StiPP is het pensioenfonds voor uitzendkrachten. Twijfel je? Kies 'Nee'.":
    "StiPP is the pension fund for temporary agency workers. Not sure? Choose 'No'.",
  "Zo ja, hoeveel maanden neem je al deel?": "If so, for how many months?",

  "Werkprofiel & documenten": "Work profile & documents",
  "Ik werk als": "I work as",
  "Chef / keuken": "Chef / kitchen",
  "Bediening / front of house": "Waiting staff / front of house",
  "Payroll, ZZP of allebei?": "Payroll, freelance (ZZP) or both?",
  Payroll: "Payroll",
  ZZP: "Freelance (ZZP)",
  Allebei: "Both",
  "Heb je eigen vervoer?": "Do you have your own transport?",
  "Wat doe je het liefst?": "What do you like to do most?",
  "Bijv. fine dining, banqueting, ontbijt…": "E.g. fine dining, banqueting, breakfast…",
  "Vertel iets over jezelf": "Tell us something about yourself",
  "Bij welke restaurants/hotels heb je recent gewerkt?": "Which restaurants/hotels have you worked at recently?",
  CV: "CV",
  Profielfoto: "Profile photo",
  "Een professionele foto helpt bij het voorstellen.": "A professional photo helps when we introduce you to clients.",
};

/** The form as the chef reads it. Only the texts change: what is saved goes by key and value. */
export function formIn(locale: Locale, form: FormDTO): FormDTO {
  if (locale !== "en") return form;
  const say = <T extends string | null>(text: T) =>
    text !== null && Object.hasOwn(FORM_IN_ENGLISH, text) ? FORM_IN_ENGLISH[text]! : text;
  return {
    ...form,
    title: say(form.title),
    description: say(form.description),
    sections: form.sections.map((section) => ({
      ...section,
      title: say(section.title),
      description: say(section.description),
      fields: section.fields.map((field) => ({
        ...field,
        label: say(field.label),
        helpText: say(field.helpText),
        placeholder: say(field.placeholder),
        options: field.options?.map((option) => ({ ...option, label: say(option.label) })) ?? null,
      })),
    })),
  };
}

const PROBLEMS_IN_ENGLISH: [RegExp, string][] = [
  [/^Dit veld is verplicht\.$/, "This field is required."],
  [/^Vul een geldig e-mailadres in\.$/, "Enter a valid email address."],
  [/^Ongeldig BSN \(klopt niet met de 11-proef\)\.$/, "This BSN is not valid. Check the digits."],
  [/^Ongeldig IBAN-nummer\.$/, "This IBAN is not valid."],
  [/^Ongeldige postcode \(bijv\. 1011 AB\)\.$/, "This postal code is not valid (e.g. 1011 AB)."],
  [/^Vul een getal in\.$/, "Enter a number."],
  [/^Minimaal (.+) tekens\.$/, "At least $1 characters."],
  [/^Maximaal (.+) tekens\.$/, "At most $1 characters."],
  [/^Minimaal (.+)\.$/, "At least $1."],
  [/^Maximaal (.+)\.$/, "At most $1."],
  [/^Ongeldige datum\.$/, "This date is not valid."],
  [/^Datum mag niet in de toekomst liggen\.$/, "The date cannot be in the future."],
  [/^Datum mag niet in het verleden liggen\.$/, "The date cannot be in the past."],
  [/^Maak een geldige keuze\.$/, "Choose one of the answers."],
  [/^Ongeldige invoer\.$/, "This answer is not valid."],
  [/^Upload een bestand\.$/, "Upload a file."],
];

/** What is wrong with an answer, as `validateForm` says it, in the language of the chef. */
export function problemIn(locale: Locale, problem: string): string {
  const known = locale === "en" ? PROBLEMS_IN_ENGLISH.find(([dutch]) => dutch.test(problem)) : undefined;
  return known ? problem.replace(...known) : problem;
}
