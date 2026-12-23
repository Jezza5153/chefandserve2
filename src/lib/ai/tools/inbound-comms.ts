/**
 * Inbound-comms tool — "wat is er binnengekomen?". Read-only, and INBOX-SCOPED to the asking
 * human: the assistant inherits exactly the inbox-access mapping (/admin/system/inboxen) of
 * whoever is chatting — a planner's AI never surfaces the owners' mailboxes; owners see per
 * their own grants (+ stray mail); super_admin sees everything. Returns sender + subject +
 * classification + inbox label + the id of the chef or klant — NEVER the raw body (untrusted
 * content stays out of the model's context; open the mail itself for the full text). With
 * `messageId` a separate reader without tools makes fixed fields of one mail
 * (`read-model/message-reader.ts`): days, times, role, number, place. Those stand in the answer, the
 * mail does not.
 */
import { z } from "zod";

import { readMessage, type Found, type ShiftRead } from "@/lib/ai/read-model/message-reader";
import { inboundAsText, inboundForViewer, listRecentInbound } from "@/lib/domain/inbound";
import { listInboxLabels, viewerInboxFilter, type ViewerInboxFilter } from "@/lib/domain/inboxes";
import { howMany, partOf } from "@/lib/domain/part-of-list";
import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";

/** The values of one shift, and which of them a person has to check. Never the words of the mail. */
function plainShift({ date, start, end, role, headcount, city, address, dressCode }: ShiftRead) {
  const fields = { dag: date, begin: start, eind: end, functie: role, aantal: headcount, plaats: city, adres: address, kleding: dressCode };
  const named = (state: Found<unknown>["state"]) => Object.entries(fields).flatMap(([name, found]) => (found.state === state ? [name] : []));
  return {
    ...Object.fromEntries(Object.entries(fields).flatMap(([name, found]) => (found.value === null ? [] : [[name, found.value]]))),
    afgeleid: named("afgeleid"),
    nietGevonden: named("niet gevonden"),
  };
}

async function shiftsIn(id: string, viewer: ViewerInboxFilter, userId: string) {
  const mail = await inboundForViewer({ id, viewer });
  if (!mail) throw new Error("deze mail bestaat niet, of staat in een inbox waar je geen toegang toe hebt");
  const reading = await readMessage({ userId, text: inboundAsText(mail), receivedAt: mail.createdAt });
  if (!reading.ok) throw new Error(reading.message);
  const { shifts, more, kind, client } = reading;
  const total = shifts.length + more;
  return {
    data: { id, soort: kind, klantVolgensDeMail: client.value, clientId: mail.matchedClientId, diensten: shifts.map(plainShift) },
    lists: [{ field: "diensten", total }],
    summary:
      total === 0
        ? "In deze mail wordt geen dienst gevraagd."
        : `In deze mail ${total === 1 ? "staat één dienst" : `staan ${total} diensten`}. Vraag na wat is afgeleid of ontbreekt voordat je iets klaarzet.`,
  };
}

export const inboundList = defineTool({
  name: "inbound.list",
  title: "Binnengekomen berichten",
  description:
    "De e-mail die bij ons is BINNENGEKOMEN: afzender, onderwerp, soort (klacht, spoed, vraag, overig) en in welke inbox, nieuwste eerst. Je ziet alleen de inboxen waar de vrager toegang toe heeft. De tekst van de mail komt bewust niet mee; met messageId krijg je van één mail welke diensten erin worden gevraagd (dag, tijden, functie, aantal, plaats). Voor 'wat is er binnengekomen / heeft er iemand geklaagd'. Niet voor nieuwe aanmeldingen van chefs en klanten (intake.list) of mail die wij zelf stuurden (email.status). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({
    unhandledOnly: z.boolean().optional().describe("Alleen mail die nog niet is afgehandeld. Standaard nee"),
    limit: limitField(50, 20),
    messageId: z.string().uuid().optional().describe("Lees de diensten uit deze ene mail. Id (uuid), uit inbound.list zonder messageId"),
  }),
  run: async (input, ctx) => {
    // The assistant's inbox view = the asking human's inbox view. Same policy as Berichten.
    const role = ctx.actor.requestedByRole;
    const [viewer, inboxLabels] = await Promise.all([
      viewerInboxFilter(ctx.actor.requestedByUserId, {
        superAdmin: role === "super_admin",
        owner: role === "owner" || role === "super_admin",
      }),
      listInboxLabels(),
    ]);
    if (input.messageId) return shiftsIn(input.messageId, viewer, ctx.actor.requestedByUserId);
    const limit = input.limit ?? 20;
    const part = partOf(await listRecentInbound({ unhandledOnly: input.unhandledOnly, limit: limit + 1, viewer, inboxLabels }), limit);
    const { rows: items, total } = part;
    if (items.length === 0) {
      return {
        data: { items: [] },
        lists: [{ field: "items", total }],
        summary: "Geen binnengekomen berichten (binnen de inboxen waar je toegang toe hebt).",
      };
    }
    const flagged = items.filter((i) => i.category === "complaint" || i.category === "urgent");
    const head = items
      .slice(0, 5)
      .map((i) => {
        const mark = i.category === "complaint" ? "⚠ " : i.category === "urgent" ? "⏱ " : "";
        const who = i.from.split("<")[0].trim() || i.from;
        return `${mark}${who}${i.subject ? ` — "${i.subject}"` : ""}${i.inbox ? ` [${i.inbox}]` : ""}`;
      })
      .join("; ");
    return {
      data: { flagged: flagged.length, items },
      lists: [{ field: "items", total }],
      summary: `${howMany(part)} bericht(en)${flagged.length ? `, ${flagged.length} klacht/spoed${total === "meer" ? ` bij de nieuwste ${items.length}` : ""}` : ""}: ${head}${items.length > 5 ? " …" : ""}.`,
    };
  },
});
