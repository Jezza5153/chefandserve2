/**
 * Klant shift change/cancel request queue — read the owner's approval inbox, and decide a
 * request. Deciding wraps the tested `decideShiftChangeRequest` domain fn (atomic decision +
 * klant outcome email + notification; an approved CANCEL really cancels the shift). The decide
 * is confirm-gated and tier `financial` (it can cancel committed work → strong confirmation).
 */
import { z } from "zod";

import { limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { pendingShiftChangeRequestsForAi } from "@/lib/ai/read-model/client-requests";
import { decideShiftChangeRequest } from "@/lib/domain/shift-change-requests";

export const clientsShiftRequests = defineTool({
  name: "clients.shift_requests",
  title: "Klant-verzoeken (wijziging/annulering)",
  description:
    "Verzoeken van klanten om een bevestigde dienst te wijzigen of af te zeggen (annuleren) die nog op een beslissing wachten: klant, dienst, soort, reden, wanneer gevraagd en, als die getoond zijn, de annuleringskosten die de klant zag, de eerstvolgende dienst eerst. Voor 'wil een klant een dienst afzeggen / welke klantverzoeken wachten op mij / welke kosten zag de klant'. Geeft het requestId voor clients.decide_shift_request. Niet voor een chef die afzegt (escalations.list) of een chef die zijn gegevens wil wijzigen (chefs.list_profile_changes). Read-only.",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({ limit: limitField(50, 20) }),
  run: async (input) => {
    const rows = await pendingShiftChangeRequestsForAi(input.limit ?? 20);
    const cancels = rows.filter((r) => r.soort === "annulering").length;
    return {
      data: { count: rows.length, requests: rows },
      summary:
        rows.length === 0
          ? "Geen openstaande klant-verzoeken."
          : `${rows.length} openstaand verzoek/verzoeken${cancels > 0 ? ` — ⚠ ${cancels} annulering(en)` : ""}.`,
    };
  },
});

export const clientsDecideShiftRequest = defineTool({
  name: "clients.decide_shift_request",
  title: "Klant-verzoek beslissen",
  description:
    "Keurt een verzoek van een klant om een dienst te wijzigen of af te zeggen goed of af. De klant krijgt vanzelf bericht. Een goedgekeurde ANNULERING zegt de dienst echt af, ook voor de chefs die erop staan; dat kan niet meer als de dienst al begonnen is. Een goedgekeurde WIJZIGING verandert nog niets aan de dienst: iemand van kantoor stemt het af met de chef en past de dienst zelf aan. Niet om één chef van een dienst te halen (placements.cancel). Bevestiging vereist.",
  risk: "financial",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    requestId: z.string().min(1, "requestId is verplicht").describe("Id van het verzoek (uuid), uit clients.shift_requests"),
    decision: z.enum(["approved", "rejected"]).describe("approved = goedkeuren, rejected = afwijzen"),
    decisionNotes: z.string().optional().describe("Toelichting. De klant leest die in de mail, en bij een goedgekeurde annulering ook de chefs die al ja hadden gezegd"),
  }),
  describeAction: (i) =>
    `Klant-verzoek ${i.requestId} ${i.decision === "approved" ? "GOEDKEUREN" : "AFWIJZEN"}${i.decisionNotes ? ` — toelichting: "${i.decisionNotes}"` : ""}. De klant krijgt automatisch bericht${i.decision === "approved" ? "; als het een annulering is, wordt de dienst geannuleerd en horen ook de chefs het." : "."}`,
  run: async (input, ctx) => {
    const res = await decideShiftChangeRequest({
      requestId: input.requestId,
      decidedBy: ctx.actor.requestedByUserId,
      decision: input.decision,
      decisionNotes: input.decisionNotes ?? null,
    });
    if (!res.ok) {
      throw new Error(
        res.error === "started"
          ? "Er is niets veranderd. Deze dienst is al begonnen of voorbij, dus via dit verzoek kun je hem niet meer annuleren. Bel de klant en wijs het verzoek af. Is er echt niet gewerkt? Dan kan iemand van kantoor de dienst annuleren op de pagina van de dienst."
          : "Er is niets veranderd: dit verzoek is al behandeld of bestaat niet meer.",
      );
    }
    const done =
      input.decision === "rejected"
        ? "Verzoek afgewezen. De dienst blijft zoals hij was. De klant krijgt bericht."
        : res.kind === "cancel"
          ? "De dienst is geannuleerd. De klant krijgt bericht, en ook elke chef die erop stond of ervoor gevraagd was."
          : "Akkoord gegeven. Er is nog niets aangepast, en alleen de klant krijgt bericht. Overleg met de chef, annuleer deze dienst en maak een nieuwe met de juiste gegevens.";
    return { data: { requestId: input.requestId, decision: input.decision, shiftId: res.shiftId }, summary: done };
  },
});
