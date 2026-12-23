/**
 * intake.list — the intake inbox (new/awaiting-triage chef applications + klant requests).
 * Read-only, owner-gated (inbox.read).
 */
import { z } from "zod";

import { areaIsOn, STILL_OFF } from "@/lib/ai/tools/acting/area";
import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { intakeInboxForAi } from "@/lib/ai/read-model/intake";
import { convertChefSubmission, convertClientSubmission, refusalText } from "@/lib/domain/conversions";

export const intakeList = defineTool({
  name: "intake.list",
  title: "Intake-inbox (nieuwe aanmeldingen)",
  description:
    "Nieuwe aanmeldingen die nog op een beslissing wachten: chefs die willen werken (naam, gewenste rol, ervaring, plaats) en klanten die iemand zoeken (bedrijf, contact, rol, wanneer, aantal). Geeft per aanmelding het submissionId voor intake.convert. Staat er vanBestaandeKlant = true, dan hebben we die klant al: er hoort een dienst bij, geen nieuw profiel, en die maakt kantoor vanuit de aanvraag in de inbox. Voor 'welke sollicitaties of aanvragen wachten op mij'. Niet voor binnengekomen mail (inbound.list) of chefs die al in het systeem staan en nog gegevens missen (onboarding.missing).",
  risk: "read",
  permission: { resource: "inbox", action: "read" },
  input: z.object({ limit: limitField(50, 15) }),
  run: async (input) => {
    const d = await intakeInboxForAi({ limit: input.limit ?? 15 });
    return {
      data: d,
      lists: [
        { field: "chefs", total: d.aantalChefs },
        { field: "klanten", total: d.aantalKlanten },
      ],
      summary:
        d.totaal === 0
          ? "De intake-inbox is leeg — geen openstaande aanmeldingen."
          : `${d.totaal} openstaande aanmelding(en): ${d.aantalChefs} chef(s) + ${d.aantalKlanten} klant(en)${d.totaal > d.chefs.length + d.klanten.length ? ", de nieuwste eerst" : ""}.`,
    };
  },
});

/** Why no link is made as long as this area is off. */
export const LINK_OFF = `Koppelen aan een profiel dat er al is: ${STILL_OFF.toLowerCase()} Open de aanmelding in de inbox en koppel daar.`;

export const intakeConvert = defineTool({
  name: "intake.convert",
  title: "Aanmelding omzetten",
  description:
    "Zet één aanmelding uit intake.list om naar een profiel: een sollicitatie wordt een chef, een aanvraag wordt een klant. Een aanmelding die al is omgezet geeft geen tweede profiel. Weigert een aanvraag van een klant die we al hebben (vanBestaandeKlant in intake.list), en een aanmelding die lijkt op een chef of klant die er al is: vertel dan wie dat is en vraag of het dezelfde is. Zo ja, koppel met linkTo. Zo nee, dan voegt een mens hem toe in de inbox. Maak het profiel nooit op een andere manier. Uitnodigen voor het portaal is een aparte stap. Voor 'maak een chef van deze sollicitatie'. Niet om gegevens van een bestaande chef te verbeteren (chefs.update_contact).",
  risk: "outbound",
  permission: { resource: "inbox", action: "triage" },
  input: z.object({
    submissionId: z.string().min(1, "submissionId is verplicht").describe("Id van de aanmelding, uit intake.list"),
    kind: z.enum(["chef", "client"]).describe("chef = sollicitatie, client = aanvraag van een klant. Staat bij de aanmelding in intake.list"),
    linkTo: z.string().optional().describe("Alleen als iemand zegt dat het dezelfde is: het id van die chef of klant (chefs.find, clients.find). Er komt dan geen nieuw profiel"),
  }),
  describeAction: (i) =>
    i.linkTo ? `Intake-aanmelding ${i.submissionId} koppelen aan een profiel dat er al is.` : `Intake-aanmelding ${i.submissionId} omzetten naar een ${i.kind === "chef" ? "chef" : "klant"}-profiel.`,
  run: async (input, ctx) => {
    if (input.linkTo && !areaIsOn("clients")) throw new Error(LINK_OFF);
    // Whether two records are the same one is for a person to say, so a likely double stops here.
    const convert = input.kind === "chef" ? convertChefSubmission : convertClientSubmission;
    const done = await convert(input.submissionId, {
      userId: ctx.actor.requestedByUserId,
      rights: ctx.actor.effectivePerms,
      via: "assistant",
      linkTo: input.linkTo,
    });
    if (!done.ok) throw new Error(refusalText(input.kind, done));
    const profile = input.kind === "chef" ? "chef-profiel" : "klant-profiel";
    return {
      data: input.kind === "chef" ? { chefId: done.id } : { clientId: done.id },
      summary:
        done.how === "already"
          ? `Deze aanmelding hoorde al bij een ${profile}. Er is niets veranderd.`
          : done.how === "linked"
            ? `Aanmelding gekoppeld aan het ${profile} dat er al was. Aan dat profiel is niets veranderd.`
            : `Aanmelding omgezet naar een ${profile}. (Uitnodigen voor het portaal is de volgende stap.)`,
    };
  },
});
