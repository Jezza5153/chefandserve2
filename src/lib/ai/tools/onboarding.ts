/**
 * Onboarding-completeness tools — the AVG-safe proactive pair:
 *   onboarding.missing          (read)  — who still misses which required fields (LABELS only).
 *   onboarding.request_missing  (act)   — message chef(s) listing exactly what to fill in.
 *
 * Neither ever reads or sends a sensitive VALUE (BSN/IBAN/ID) — only WHICH fields are missing.
 * The chase wraps the tested createProfileDataRequest (email + contact-log). Bulk chase mirrors
 * chefs.send_availability_reminder: owner-triggered + confirm-gated.
 */
import { z } from "zod";

import { chefIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { chefOnboardingStatus, sweepChefOnboarding } from "@/lib/ai/read-model/onboarding";
import { createProfileDataRequest } from "@/lib/domain/profile-data-requests";

export const onboardingMissing = defineTool({
  name: "onboarding.missing",
  title: "Ontbrekende onboarding-gegevens",
  description:
    "Welke verplichte gegevens chefs nog missen om te mogen werken en betaald te worden (BSN, IBAN, ID-kopie, adres, rekeninghouder, dienstverband). Met een chefId die ene chef, zonder chefId alle actieve chefs die nog niet compleet zijn, minst compleet eerst. Geeft alleen de namen van de velden, nooit de gegevens zelf. Niet voor velden die helpen bij het voorstellen (chefs.profile_completeness), documenten die verlopen (documents.expiring) of klanten (client_onboarding.missing). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: z.string().optional().describe("Id van de chef (uuid), uit chefs.find. Weglaten = alle actieve chefs die iets missen") }),
  run: async (input) => {
    if (input.chefId) {
      const st = await chefOnboardingStatus(input.chefId);
      if (!st) throw new Error("deze chef bestaat niet (meer)");
      return {
        data: st,
        summary: st.ready
          ? `${st.chef} is compleet — alle verplichte gegevens aanwezig.`
          : `${st.chef} mist nog: ${st.missing.join(", ")}${st.idExpired ? " · ⚠ ID verlopen" : st.idExpiringSoon ? " · ⚠ ID verloopt binnenkort" : ""}.`,
      };
    }
    const sweep = await sweepChefOnboarding();
    return {
      data: { count: sweep.length, chefs: sweep },
      summary:
        sweep.length === 0
          ? "Alle actieve chefs hebben hun verplichte gegevens compleet. 👍"
          : `${sweep.length} chef(s) missen nog verplichte gegevens (minst compleet eerst): ${sweep.slice(0, 4).map((c) => `${c.chef} (${c.missing.length} velden)`).join(", ")}${sweep.length > 4 ? " …" : ""}.`,
    };
  },
});

export const onboardingRequestMissing = defineTool({
  name: "onboarding.request_missing",
  title: "Ontbrekende gegevens opvragen",
  description:
    "Mailt chefs welke verplichte gegevens ze nog moeten aanvullen, ieder met zijn eigen lijst en een link naar het intakeformulier. Met een chefId alleen die chef, zonder chefId ALLE actieve chefs die nog iets missen. In de mail staan alleen de namen van de velden. Kijk eerst met onboarding.missing wie wat mist. Niet voor velden die je zelf kiest (chefs.request_profile_data) of beschikbaarheid (chefs.send_availability_reminder). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "chefs", action: "write" },
  input: z.object({ chefId: chefIdField.optional().describe("Id van de chef (uuid), uit chefs.find. Weglaten = ALLE actieve chefs die iets missen") }),
  describeAction: (i) =>
    i.chefId
      ? `Verzoek om ontbrekende gegevens sturen naar chef ${i.chefId}.`
      : "Naar ÁLLE actieve chefs met ontbrekende gegevens een verzoek sturen (ieder met hun eigen lijstje).",
  run: async (input, ctx) => {
    const targets = input.chefId
      ? await (async () => {
          const st = await chefOnboardingStatus(input.chefId!);
          if (!st) throw new Error("deze chef bestaat niet (meer)");
          return st.ready ? [] : [st];
        })()
      : await sweepChefOnboarding();

    if (targets.length === 0) {
      return { data: { sent: 0 }, summary: input.chefId ? "Deze chef is al compleet — geen verzoek nodig." : "Geen chefs met ontbrekende gegevens — niets te versturen." };
    }

    let sent = 0;
    const failed: string[] = [];
    for (const t of targets) {
      const res = await createProfileDataRequest({
        chefId: t.chefId,
        requestedFields: t.missing,
        createdBy: ctx.actor.requestedByUserId,
      });
      if (res.ok) sent++;
      else failed.push(t.chef);
    }
    return {
      data: { sent, failed: failed.length },
      summary: `${sent} chef(s) een verzoek gestuurd met hun ontbrekende gegevens${failed.length ? ` (${failed.length} mislukt: ${failed.join(", ")})` : ""}.`,
    };
  },
});
