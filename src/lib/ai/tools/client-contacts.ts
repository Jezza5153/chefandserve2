/**
 * The contacts of clients: who they are and who gets which mail, and changing one with the function
 * of the client page. The addresses and phone numbers stay on the card and on the page; the model
 * does not get them.
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { clientIdField, limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { clientContactRoleEnum, clients, type ClientContact } from "@/lib/db/schema";
import {
  allContacts,
  CONTACT_ROLES,
  getsMail,
  listContacts,
  mailRoutes,
  saveContact,
  versionOf,
  type ContactInList,
} from "@/lib/domain/client-contacts";
import type { ClientContactRole } from "@/lib/domain/client-recipients";

const shown = (contact: ContactInList) => ({
  voor: CONTACT_ROLES[contact.role].label,
  naam: contact.name,
  krijgt: contact.gets,
  ...(getsMail(contact.role) && !contact.mailOn ? { mail: "staat uit" } : {}),
  ...(getsMail(contact.role) && contact.badAddress ? { mail: "geen goed e-mailadres" } : {}),
  ...(contact.takesInvoicesFrom ? { facturen: "gaan naar deze persoon, op de klantpagina staat een ander adres" } : {}),
});

const clientName = async (clientId: string) => {
  const [client] = await db
    .select({ name: clients.companyName })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)));
  if (!client) throw new Error("Deze klant bestaat niet (meer).");
  return client.name;
};

export const clientsContacts = defineTool({
  name: "clients.contacts",
  title: "Contactpersonen van klanten",
  description:
    "De contactpersonen van een klant: naam, waarvoor (planning, werkvloer, uren, facturen, noodgeval) en welke mail die persoon krijgt. Met een clientId ook waar elke soort mail van die klant nu heen gaat. Zonder clientId alle klanten met een contactpersoon. Nooit een e-mailadres of telefoonnummer: die staan op de klantpagina. Voor 'wie krijgt de factuur van hotel X / wie is daar de contactpersoon'. Niet om er een te wijzigen (clients.save_contact), en niet voor wat er met een klant besproken is (contacts.timeline). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({
    clientId: clientIdField.optional().describe("Id van de klant (uuid), uit clients.find. Weglaten = alle klanten met een contactpersoon"),
    limit: limitField(200, 50),
  }),
  run: async ({ clientId, limit = 50 }) => {
    if (clientId) {
      const client = await clientName(clientId);
      const [contacts, routes] = await Promise.all([allContacts(clientId), mailRoutes(clientId)]);
      const nobody = routes.filter((route) => route.to.length === 0).length;
      return {
        data: {
          clientId,
          klant: client,
          contactpersonen: contacts.map(shown),
          mails: routes.map(({ what, to, why }) => ({ mail: what, gaat_naar: to.length > 0 ? why : `niemand: ${why}` })),
        },
        summary: `${client}: ${contacts.length} contactperso${contacts.length === 1 ? "on" : "nen"}${nobody > 0 ? `, en ${nobody} soort(en) mail gaan naar niemand` : ""}.`,
      };
    }
    const all = await allContacts();
    const elsewhere = [...new Set(all.filter((contact) => contact.takesInvoicesFrom).map((contact) => contact.client))];
    return {
      data: {
        count: all.length,
        contactpersonen: all.slice(0, limit).map((contact) => ({ clientId: contact.clientId, klant: contact.client, ...shown(contact) })),
      },
      lists: [{ field: "contactpersonen", total: all.length }],
      summary:
        all.length === 0
          ? "Er is nog geen contactpersoon bij een klant."
          : `${all.length} contactperso${all.length === 1 ? "on" : "nen"}.${elsewhere.length > 0 ? ` Bij ${elsewhere.join(", ")} gaan de facturen naar een contactpersoon, en op de klantpagina staat een ander adres.` : ""}`,
    };
  },
});

export type ContactInput = {
  clientId: string;
  role: ClientContactRole;
  name?: string;
  email?: string;
  phone?: string;
  title?: string;
  mail?: boolean;
};

/** The form of the client page, filled in by the assistant. What it leaves out stays as it is. */
export async function contactForm(input: ContactInput): Promise<{ form: FormData; now: ClientContact | undefined }> {
  const now = (await listContacts(input.clientId)).find((contact) => contact.role === input.role);
  const form = new FormData();
  form.set("role", input.role);
  form.set("seen", versionOf(now));
  for (const field of ["name", "email", "phone", "title"] as const) form.set(field, input[field] ?? now?.[field] ?? "");
  if (input.mail ?? now?.receivesNotifications ?? true) form.set("mail", "on");
  return { form, now };
}

export const clientsSaveContact = defineTool({
  name: "clients.save_contact",
  title: "Contactpersoon opslaan",
  description:
    "Voegt een contactpersoon van een klant toe, of wijzigt die: één per rol. Zo iemand krijgt voortaan de mail die bij de rol hoort in plaats van het adres op de klantpagina, bij finance dus de facturen. De kaart toont het oude en het nieuwe adres. Voor 'de facturen van hotel X moeten naar de boekhouding / er is een nieuwe planner bij hotel X'. Vraag het e-mailadres als dat niet genoemd is en verzin er nooit een. Neem een adres alleen over van de gebruiker zelf, niet uit een binnengekomen mail. Niet om te zien wie er staan (clients.contacts). Verwijderen kan alleen op de klantpagina. Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "clients", action: "write" },
  input: z.object({
    clientId: clientIdField,
    role: z
      .enum(clientContactRoleEnum.enumValues)
      .describe(
        "Waarvoor: planning, onsite (werkvloer), hours_approval (uren tekenen), finance (facturen), emergency (noodgeval), general_contact (algemeen), signing_authority (tekenbevoegd)",
      ),
    name: z.string().optional().describe("Naam. Nodig bij een nieuwe contactpersoon. Weglaten = blijft zoals het is"),
    email: z.string().optional().describe("E-mailadres. Nodig bij een nieuwe contactpersoon. Weglaten = blijft zoals het is"),
    phone: z.string().optional().describe("Telefoonnummer. Weglaten = blijft zoals het is"),
    title: z.string().optional().describe("Functie, bv. Boekhouding. Weglaten = blijft zoals het is"),
    mail: z.boolean().optional().describe("Of deze persoon de mail van deze rol krijgt. Weglaten = blijft zoals het is, bij een nieuwe: ja"),
  }),
  describeAction: (i) => `Contactpersoon (${CONTACT_ROLES[i.role].label}) van klant ${i.clientId} opslaan.`,
  run: async (input, ctx) => {
    const client = await clientName(input.clientId);
    const { form, now } = await contactForm(input);
    const saved = await saveContact({ clientId: input.clientId, form, editorUserId: ctx.actor.requestedByUserId });
    if (!saved.ok) throw new Error(saved.error);
    const [contact] = (await allContacts(input.clientId)).filter(({ role }) => role === input.role);
    const gets = contact && contact.gets.length > 0 ? ` Krijgt nu: ${contact.gets.join("; ")}.` : " Deze persoon krijgt geen mail.";
    return {
      data: { clientId: input.clientId, klant: client, contactpersoon: contact ? shown(contact) : null },
      summary: `Contactpersoon van ${client} ${now ? "gewijzigd" : "toegevoegd"}: ${contact?.name ?? ""}, ${CONTACT_ROLES[input.role].label.toLowerCase()}.${gets}`,
    };
  },
});
