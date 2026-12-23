/**
 * Client onboarding-completeness tool — the B2B read sibling of onboarding.missing (chefs).
 *
 *   client_onboarding.missing  (read) — which klanten still miss which required company data.
 *
 * Returns only WHICH fields are missing (labels) — never contact PII or any value (AVG-safe).
 * Read-only; the proactive nudge (messaging the klant) is a separate, gated follow-up.
 */
import { z } from "zod";

import { clientOnboardingStatus, sweepClientOnboarding } from "@/lib/ai/read-model/client-onboarding";
import { defineTool } from "@/lib/ai/tools/registry";

export const clientOnboardingMissing = defineTool({
  name: "client_onboarding.missing",
  title: "Ontbrekende klant-onboarding",
  description:
    "Welke bedrijfsgegevens klanten nog missen (bedrijfsnaam, bezoekadres, KvK/BTW, rechtsvorm, contactpersoon, tekenbevoegde, RI&E). Met een clientId die ene klant, zonder clientId alle prospects en actieve klanten die nog niet compleet zijn, minst compleet eerst. Geeft alleen de namen van de velden, nooit de gegevens zelf. Niet voor chefs (onboarding.missing). Read-only.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ clientId: z.string().optional().describe("Id van de klant (uuid), uit clients.find. Weglaten = alle klanten die nog iets missen") }),
  pages: "clients",
  run: async (input) => {
    if (input.clientId) {
      const st = await clientOnboardingStatus(input.clientId);
      if (!st) throw new Error("deze klant bestaat niet (meer)");
      return {
        data: st,
        summary: st.ready
          ? `${st.client} is compleet — alle verplichte bedrijfsgegevens aanwezig.`
          : `${st.client} mist nog: ${st.missing.join(", ")}${st.submitted ? "" : " · onboarding nog niet ingediend"}.`,
      };
    }
    const sweep = await sweepClientOnboarding();
    return {
      data: { count: sweep.length, clients: sweep },
      summary:
        sweep.length === 0
          ? "Alle prospect/actieve klanten hebben hun bedrijfsgegevens compleet. 👍"
          : `${sweep.length} klant(en) missen nog gegevens (minst compleet eerst): ${sweep
              .slice(0, 4)
              .map((c) => `${c.client} (${c.missing.length} velden)`)
              .join(", ")}${sweep.length > 4 ? " …" : ""}.`,
    };
  },
});
