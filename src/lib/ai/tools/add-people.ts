/**
 * chefs.create and clients.create: a new record, with the function of the forms of the office.
 *
 * Whether somebody who looks alike is the same one is for a person to say, with both next to each
 * other. So a likely double stops here: the answer names who was found and where to go on.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { segmentEnum, vakniveauEnum } from "@/lib/db/schema";
import {
  canJudge,
  createChef,
  createClient,
  matchText,
  type Added,
  type ChefFields,
  type ClientFields,
  type PersonKind,
} from "@/lib/domain/new-people";
import { FOUND_US } from "@/lib/domain/origin-label";
import { cleanOrigin } from "@/lib/origin";
import { typedFields } from "@/lib/typed-fields";

const SCREEN: Record<PersonKind, string> = {
  chef: "Chefs, Nieuwe chef (/admin/business/chefs/new)",
  client: "Klanten, Nieuwe klant (/admin/business/clients/new)",
};

/** Why nobody was added, with the names of who was found. Never an address or phone number. */
export function refusedText(kind: PersonKind, { error, same }: Extract<Added, { ok: false }>): string {
  if (!same) return error;
  const found = `${error} Gevonden: ${same.map((match) => matchText(kind, match)).join("; ")}.`;
  return canJudge(same) ? `${found} Is het toch iemand anders? Toevoegen kan dan alleen op het scherm: ${SCREEN[kind]}.` : found;
}

/** Reads what the model gave the way the form of the office does. */
function typedFrom(input: Record<string, unknown>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(input)) if (typeof value === "string") form.set(name, value);
  return typedFields(form);
}

const HOW = Object.keys(FOUND_US) as [string, ...string[]];
const howField = z
  .enum(HOW)
  .optional()
  .describe(`Hoe deze persoon bij ons kwam: ${Object.entries(FOUND_US).map(([key, label]) => `${key} (${label})`).join(", ")}. Weglaten = onbekend`);
const rateField = (which: string) =>
  z.string().optional().describe(`${which} uurtarief in euro's, zoals de gebruiker het zegt, bv. "32,50". Weglaten = nog niet bekend`);

const chefInput = z.object({
  fullName: z.string().min(1, "de naam is verplicht").describe("Voor- en achternaam"),
  email: z.string().optional().describe("E-mailadres. Een van de twee is nodig: e-mailadres of telefoonnummer"),
  phone: z.string().optional().describe("Telefoonnummer. Een van de twee is nodig: e-mailadres of telefoonnummer"),
  city: z.string().optional().describe("Woonplaats"),
  vakniveau: z.enum(vakniveauEnum.enumValues).optional().describe("Vakniveau. Weglaten = nog niet bekend"),
  segments: z.array(z.enum(segmentEnum.enumValues)).optional().describe("Waar deze chef werkt"),
  rateMin: rateField("Laagste"),
  rateMax: rateField("Hoogste"),
  how: howField,
});

/** The fields for `createChef`, or in words what is wrong with them. */
export function chefFields(input: z.infer<typeof chefInput>): ChefFields | string {
  const typed = typedFrom(input);
  const fields: ChefFields = {
    fullName: typed.required("fullName", "Naam"),
    email: typed.email("email", "E-mail"),
    phone: typed.text("phone") || null,
    city: typed.text("city") || null,
    vakniveau: input.vakniveau ?? null,
    segments: input.segments?.length ? input.segments : null,
    hourlyRateMinCents: typed.rate("rateMin", "Tarief van"),
    hourlyRateMaxCents: typed.rate("rateMax", "Tarief tot"),
    origin: cleanOrigin({ how: input.how }),
  };
  return typed.problem() ?? fields;
}

const clientInput = z.object({
  companyName: z.string().min(1, "de bedrijfsnaam is verplicht").describe("Naam van het bedrijf"),
  contactName: z.string().optional().describe("Naam van de contactpersoon"),
  email: z.string().optional().describe("E-mailadres. Zonder e-mailadres krijgt deze klant geen mail"),
  phone: z.string().optional().describe("Telefoonnummer"),
  address: z.string().optional().describe("Straat en huisnummer"),
  city: z.string().optional().describe("Plaats"),
  how: howField,
});

/** The fields for `createClient`, or in words what is wrong with them. */
export function clientFields(input: z.infer<typeof clientInput>): ClientFields | string {
  const typed = typedFrom(input);
  const fields: ClientFields = {
    companyName: typed.required("companyName", "Bedrijfsnaam"),
    contactName: typed.text("contactName") || null,
    email: typed.email("email", "E-mail"),
    phone: typed.text("phone") || null,
    address: typed.text("address") || null,
    city: typed.text("city") || null,
    origin: cleanOrigin({ how: input.how }),
  };
  return typed.problem() ?? fields;
}

export const chefsCreate = defineTool({
  name: "chefs.create",
  title: "Nieuwe chef toevoegen",
  description:
    "Voegt een nieuwe chef toe die belde of binnenliep, met status onboarding. Lijkt er al iemand op, dan wordt er niets toegevoegd en noemt het antwoord wie dat is: geef dat door, kies nooit zelf. De chef krijgt geen bericht en geen login; uitnodigen is de volgende stap, op de chefpagina. Vraag eerst om een e-mailadres of telefoonnummer en verzin niets. Voor 'zet Daan Jansen erin als nieuwe chef'. Niet voor een sollicitatie die in de inbox staat (intake.convert), een nieuwe klant (clients.create) of een chef die er al is (chefs.find, chefs.update_contact). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "chefs", action: "write" },
  input: chefInput,
  describeAction: (i) => `Nieuwe chef toevoegen: ${i.fullName}.`,
  run: async (input, { actor }) => {
    const fields = chefFields(input);
    if (typeof fields === "string") throw new Error(fields);
    const added = await createChef({ fields, userId: actor.requestedByUserId, rights: actor.effectivePerms, via: "assistant" });
    if (!added.ok) throw new Error(refusedText("chef", added));
    return {
      data: { chefId: added.id },
      summary: `${fields.fullName} is toegevoegd als chef en staat op onboarding. Er is geen bericht verstuurd: uitnodigen voor het portaal is de volgende stap.`,
    };
  },
});

export const clientsCreate = defineTool({
  name: "clients.create",
  title: "Nieuwe klant toevoegen",
  description:
    "Voegt een nieuwe klant toe die belde, met status prospect. Lijkt er al een klant op, dan wordt er niets toegevoegd en noemt het antwoord welke dat is: geef dat door, kies nooit zelf. De klant krijgt geen bericht en geen login; uitnodigen is de volgende stap, op de klantpagina. Verzin geen adres of nummer. Voor 'maak Hotel Noord aan als klant'. Niet voor een aanvraag die in de inbox staat (intake.convert), een nieuwe chef (chefs.create), een klant die er al is (clients.find) of een contactpersoon erbij (clients.save_contact). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "clients", action: "write" },
  input: clientInput,
  describeAction: (i) => `Nieuwe klant toevoegen: ${i.companyName}.`,
  run: async (input, { actor }) => {
    const fields = clientFields(input);
    if (typeof fields === "string") throw new Error(fields);
    const added = await createClient({ fields, userId: actor.requestedByUserId, rights: actor.effectivePerms, via: "assistant" });
    if (!added.ok) throw new Error(refusedText("client", added));
    return {
      data: { clientId: added.id },
      summary: `${fields.companyName} is toegevoegd als klant en staat op prospect. Er is geen bericht verstuurd: uitnodigen voor het portaal is de volgende stap.`,
    };
  },
});
