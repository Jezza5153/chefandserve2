/**
 * Contact-timeline tool — "wanneer/hoe spraken we [chef of klant] het laatst?". Reads the
 * contact_logs ops log. Read-only. The tool asks chefs.read, and a klant takes clients.read too, the
 * same as the notes in knowledge.search.
 */
import { z } from "zod";

import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { contactTimeline } from "@/lib/ai/read-model/contacts";
import { howMany } from "@/lib/domain/part-of-list";
import { logContactFromAi } from "@/lib/ai/actions/log-contact";

const CHANNEL_NL: Record<string, string> = {
  phone: "telefonisch", whatsapp: "via WhatsApp", email: "per e-mail", in_person: "persoonlijk",
};
const OUTCOME_NL: Record<string, string> = {
  spoken: "gesproken", no_answer: "geen gehoor", callback_requested: "terugbellen gevraagd", note_only: "notitie",
};

export const contactsTimeline = defineTool({
  name: "contacts.timeline",
  title: "Contactgeschiedenis (chef of klant)",
  description:
    "Wanneer en hoe er contact was met één chef of klant: kanaal (telefoon, WhatsApp, e-mail, persoonlijk), uitkomst en notitie, nieuwste eerst. Voor 'wanneer spraken we chef X voor het laatst'. Niet voor de vraag of iemand te bereiken is (chefs.reachability, clients.reachability) of zoeken in alle notities (knowledge.search). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    targetType: z.enum(["chef", "client"]).describe("chef of client (klant)"),
    targetId: z.string().min(1, "targetId is verplicht").describe("Id (uuid) van de chef uit chefs.find, of van de klant uit clients.find"),
    limit: limitField(25, 10),
  }),
  run: async (input, ctx) => {
    // Before anything is looked up, so the answer does not tell whether there is such a klant.
    if (input.targetType === "client" && !ctx.actor.effectivePerms.has("clients.read")) {
      throw new Error("contactmomenten met klanten mag je niet bekijken");
    }
    const data = await contactTimeline({
      targetType: input.targetType,
      targetId: input.targetId,
      limit: input.limit ?? 10,
    });
    if (!data) throw new Error(input.targetType === "chef" ? "deze chef bestaat niet (meer)" : "deze klant bestaat niet (meer)");
    const { target, rows: entries, total } = data;
    const last = entries[0];
    return {
      data: { target, entries },
      lists: [{ field: "entries", total }],
      summary: !last
        ? `Nog geen contactmomenten met ${target.name}.`
        : `${howMany(data)} contactmoment(en) met ${target.name}; laatste via ${last.channel}${last.outcome ? ` (${last.outcome})` : ""}.`,
    };
  },
});

export const contactsLog = defineTool({
  name: "contacts.log",
  title: "Contact vastleggen",
  description:
    "Legt een gesprek of contact met een chef of klant vast dat al geweest is: kanaal, uitkomst en een notitie. Het staat daarna in contacts.timeline. Er gaat niets naar de chef of klant. Voor 'noteer dat ik chef X net sprak en ...'. Niet voor een belofte of afspraak die nog komt (agenda.remember). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "chefs", action: "write" },
  input: z.object({
    targetType: z.enum(["chef", "client"]).describe("chef of client (klant)"),
    targetId: z.string().min(1, "targetId is verplicht").describe("Id (uuid) van de chef uit chefs.find, of van de klant uit clients.find"),
    targetName: z.string().optional().describe("Naam van de chef of klant, zodat de gebruiker bij het bevestigen ziet om wie het gaat"),
    channel: z.enum(["phone", "whatsapp", "email", "in_person"]).describe("phone = telefoon, in_person = persoonlijk"),
    outcome: z
      .enum(["spoken", "no_answer", "callback_requested", "note_only"])
      .optional()
      .describe("spoken = gesproken, no_answer = geen gehoor, callback_requested = terugbellen gevraagd, note_only = alleen een notitie. Standaard note_only"),
    note: z.string().min(1, "een notitie is verplicht").describe("Wat er besproken is"),
  }),
  describeAction: (i) =>
    `Contact vastleggen bij ${i.targetType === "chef" ? "chef" : "klant"} ${i.targetName ?? i.targetId} (${CHANNEL_NL[i.channel]}${i.outcome ? `, ${OUTCOME_NL[i.outcome]}` : ""}):\n"${i.note}"`,
  run: async (input, ctx) => {
    const { id } = await logContactFromAi({
      actorUserId: ctx.actor.requestedByUserId,
      targetType: input.targetType,
      targetId: input.targetId,
      channel: input.channel,
      outcome: input.outcome,
      note: input.note,
    });
    return {
      data: { id },
      summary: `Contact vastgelegd bij ${input.targetName ?? (input.targetType === "chef" ? "de chef" : "de klant")}.`,
    };
  },
});
