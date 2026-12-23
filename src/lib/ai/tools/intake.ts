/**
 * intake.list — the intake inbox (new/awaiting-triage chef applications + klant requests).
 * Read-only, owner-gated (inbox.read).
 */
import { z } from "zod";

import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { intakeInboxForAi } from "@/lib/ai/read-model/intake";
import { convertChefSubmission, convertClientSubmission } from "@/lib/domain/conversions";

export const intakeList = defineTool({
  name: "intake.list",
  title: "Intake-inbox (nieuwe aanmeldingen)",
  description:
    "Nieuwe aanmeldingen die nog op een beslissing wachten: chefs die willen werken (naam, gewenste rol, ervaring, plaats) en klanten die iemand zoeken (bedrijf, contact, rol, wanneer, aantal). Geeft per aanmelding het submissionId voor intake.convert. Voor 'welke sollicitaties of aanvragen wachten op mij'. Niet voor binnengekomen mail (inbound.list) of chefs die al in het systeem staan en nog gegevens missen (onboarding.missing). Read-only.",
  risk: "read",
  permission: { resource: "inbox", action: "read" },
  input: z.object({ limit: limitField(50, 15) }),
  run: async (input) => {
    const d = await intakeInboxForAi({ limit: input.limit ?? 15 });
    return {
      data: d,
      summary:
        d.totaal === 0
          ? "De intake-inbox is leeg — geen openstaande aanmeldingen."
          : `${d.totaal} openstaande aanmelding(en): ${d.chefs.length} chef(s) + ${d.klanten.length} klant(en).`,
    };
  },
});

export const intakeConvert = defineTool({
  name: "intake.convert",
  title: "Aanmelding omzetten",
  description:
    "Zet één aanmelding uit intake.list om naar een profiel: een sollicitatie wordt een chef, een aanvraag wordt een klant. Een aanmelding die al is omgezet geeft geen tweede profiel. Uitnodigen voor het portaal is een aparte stap. Voor 'maak een chef van deze sollicitatie'. Niet om gegevens van een bestaande chef te verbeteren (chefs.update_contact). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "inbox", action: "triage" },
  input: z.object({
    submissionId: z.string().min(1, "submissionId is verplicht").describe("Id van de aanmelding (uuid), uit intake.list"),
    kind: z.enum(["chef", "client"]).describe("chef = sollicitatie, client = aanvraag van een klant. Staat bij de aanmelding in intake.list"),
  }),
  describeAction: (i) => `Intake-aanmelding ${i.submissionId} omzetten naar een ${i.kind === "chef" ? "chef" : "klant"}-profiel.`,
  run: async (input, ctx) => {
    try {
      if (input.kind === "chef") {
        const { chefId } = await convertChefSubmission(input.submissionId, ctx.actor.requestedByUserId);
        return { data: { chefId }, summary: "Aanmelding omgezet naar een chef-profiel. (Uitnodigen voor het portaal is de volgende stap.)" };
      }
      const { clientId } = await convertClientSubmission(input.submissionId, ctx.actor.requestedByUserId);
      return { data: { clientId }, summary: "Aanmelding omgezet naar een klant-profiel. (Uitnodigen voor het portaal is de volgende stap.)" };
    } catch (e) {
      throw new Error(e instanceof Error && /not found/i.test(e.message) ? "deze aanmelding bestaat niet (meer)" : "kon de aanmelding niet omzetten");
    }
  },
});
