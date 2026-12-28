/** clients.update: one or more fields of a client, read and refused in the same words as on the client page. */
import { z } from "zod";

import { clientSteps } from "@/lib/ai/runtime/undo/clients";
import { formOf, inWords, named, refuse, setInput, wordOf, type Choice } from "@/lib/ai/tools/acting/typed-set";
import { clientIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { clientStatusEnum } from "@/lib/db/schema";
import { changeClient, CLIENT_BRIEFING, CLIENT_FIELDS, type ClientField, clientValue, findClientRow, readClientForm } from "@/lib/domain/client-edit";
import { CLIENT_TAG_OPTIONS, CLIENT_TYPE_OPTIONS, clientTagLabel, clientTypeLabel } from "@/lib/domain/client-taxonomy";
import { whoSharesEmail } from "@/lib/domain/shared-email";
import { formatClientStatus } from "@/lib/labels";

/** The notes are not in here: what the assistant should keep goes in its memory, with who said it. */
const OPEN = Object.keys(CLIENT_FIELDS).filter((field) => field !== "notes") as [ClientField, ...ClientField[]];
/** What an invoice says, where it goes and when it has to be paid. */
const ON_INVOICES: readonly ClientField[] = ["billingEmail", "paymentTermsDays", "btw", "kvk", "companyName"];
/** Somebody else gets the mail, the client is not booked any more, or a chef reads it. */
const WEIGHTY: readonly ClientField[] = ["email", "status", ...CLIENT_BRIEFING];
const CHOICES: Partial<Record<ClientField, readonly Choice[]>> = {
  status: named(clientStatusEnum.enumValues, formatClientStatus),
  clientType: named(CLIENT_TYPE_OPTIONS.map((option) => option.value), clientTypeLabel),
  clientTags: named(CLIENT_TAG_OPTIONS.map((option) => option.value), clientTagLabel),
};

const clientUpdate = z.object({ clientId: clientIdField, set: setInput(OPEN, "clientTags") });
export type ClientUpdate = z.infer<typeof clientUpdate>;

/** What stands in a field, in words. */
export const clientValueInWords = (field: ClientField, value: unknown): string =>
  inWords(value, field === "paymentTermsDays" ? (days) => `${days} dagen` : wordOf(CHOICES[field]));

/** What the input asks, read like the form of the page. The card and the tool read it with this same function. */
export async function readClientUpdate({ clientId, set: asked }: ClientUpdate) {
  const client = (await findClientRow(clientId)) ?? refuse("Deze klant bestaat niet (meer).");
  const form = formOf<ClientField>(asked, {
    fields: CLIENT_FIELDS,
    valueOf: (field) => clientValue(client, field),
    lists: ["clientTags"],
    choices: CHOICES,
  });
  const { set, problem } = readClientForm(form, asked.map(({ field }) => field));
  if (problem) refuse(problem);
  if (set.email && set.email !== client.email?.toLowerCase()) {
    const names = await whoSharesEmail("client", clientId, set.email);
    if (names) refuse(`${set.email} staat ook bij ${names}. Is dat zo bedoeld, zet het er dan zelf op, op de klantpagina.`);
  }
  return { client, set };
}

export const clientsUpdate = defineTool({
  name: "clients.update",
  title: "Gegevens van een klant wijzigen",
  description:
    "Wijzigt wat kantoor op de klantpagina invult: contact, adres, klanttype en tags, het oordeel van kantoor, status, wat chefs lezen (aankomst, parkeren, kleding, meenemen) en wat op facturen staat (factuur-e-mail, betalingstermijn, btw, KvK, bedrijfsnaam). Voor 'chefs moeten bij Hotel A via de achteringang'. Wat chefs lezen, facturen, e-mail en status vragen eerst een ja. Niet voor een contactpersoon met een eigen rol (clients.save_contact), een verzoek van de klant zelf (clients.decide_shift_request) of een losse notitie (memory.remember).",
  risk: "self",
  raise: ({ set }) => {
    const has = (fields: readonly ClientField[]) => set.some(({ field }) => fields.includes(field));
    return has(ON_INVOICES) ? "financial" : has(WEIGHTY) ? "outbound" : null;
  },
  permission: { resource: "clients", action: "write" },
  input: clientUpdate,
  describeAction: ({ set }) => `Gegevens van een klant wijzigen: ${set.map(({ field }) => CLIENT_FIELDS[field].label).join(", ")}.`,
  run: async (input, { actor }) => {
    const { client, set } = await readClientUpdate(input);
    const res = await changeClient({ clientId: client.id, set, editorUserId: actor.requestedByUserId });
    if (!res.ok) return refuse(res.error);
    const changed = res.changed.map((field) => CLIENT_FIELDS[field].label.toLowerCase());
    return {
      data: { clientId: client.id, changed },
      undo: clientSteps(res),
      summary: changed.length > 0 ? `${res.name} bijgewerkt (${changed.join(", ")}).` : "Er is niets gewijzigd: het stond al zo.",
    };
  },
});
