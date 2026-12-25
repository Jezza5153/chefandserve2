/**
 * Client deep-dive tool — "tell me about this klant". Wraps the klant-360 read-model
 * (hardened getClientSummary). Read-only. Brain resolves a name to a clientId with
 * clients.find first, then drills in here.
 */
import { z } from "zod";

import { clientIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { clientHistory, clientReachability } from "@/lib/ai/read-model/clients";
import { clientMyTemplates } from "@/lib/ai/read-model/client-self";
import { getClientHealth } from "@/lib/domain/client-history";

export const clientsHistory = defineTool({
  name: "clients.history",
  title: "Klant-overzicht (360)",
  description:
    "Eén klant in cijfers: diensten (totaal, afgerond, open, komend), bezetting, gewerkte uren, omzet (wat de klant betaalt) en tariefmarge in euro, vaste en losse chefs met de top, gegeven beoordelingen, en hoe snel ze uren aftekenen. Voor 'hoeveel besteedt klant X / welke chefs werken er / wat verdienen we aan ze'. Niet voor het korte oordeel (clients.health) of wat er over de klant genoteerd is (clients.dossier).",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ clientId: clientIdField }),
  run: async (input) => {
    const data = await clientHistory(input.clientId);
    if (!data) throw new Error("deze klant bestaat niet (meer)");
    return {
      data,
      summary: `${data.client.name}: ${data.completedShifts} afgeronde dienst(en), €${data.spendEur.toLocaleString("nl-NL")} besteed, ${data.distinctChefs} chef(s)${
        data.pendingSignoff > 0 ? `, ${data.pendingSignoff} uren wachten op handtekening` : ""
      }.`,
    };
  },
});

export const clientsHealth = defineTool({
  name: "clients.health",
  title: "Is dit een goede klant? (verdict)",
  description:
    "Een kort oordeel over één klant: sterk, goed of vraagt aandacht, met de sterke punten (volume, tariefmarge, vaste chefs, snel tekenen) en de aandachtspunten (negatieve tariefmarge, openstaande handtekeningen, geen nieuwe diensten, geen feedback). Voor 'is dit een goede klant'. Niet voor de cijfers zelf (clients.history) of een lijst van klanten die geld kosten (clients.loss_making).",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ clientId: clientIdField }),
  run: async (input) => {
    const data = await getClientHealth(input.clientId);
    if (!data) throw new Error("deze klant bestaat niet (meer)");
    const v = data.verdict;
    return {
      data: { verdict: v, signals: { completedShifts: data.summary.completedShifts, tariefmargeEur: Math.round(data.summary.marginCents / 100), pendingSignoff: data.summary.pendingSignoff } },
      summary:
        `${v.headline}. ${v.summary}` +
        (v.watchpoints.length ? ` Aandacht: ${v.watchpoints.join("; ")}.` : "") +
        (v.strengths.length ? ` Sterk: ${v.strengths.join("; ")}.` : ""),
    };
  },
});

export const clientsReachability = defineTool({
  name: "clients.reachability",
  title: "Bereikbaarheid van een klant",
  description:
    "Langs welke wegen één klant te bereiken is: portaal, pushbericht en e-mail, elk ja of nee, met het AANTAL adressen waar een algemene mail aankomt en of er een apart factuuradres is. Ook welke mails niet naar deze klant gaan en waarom (zelf uitgezet, geen adres, staat uit voor iedereen) en wat terugkwam. Voor 'krijgt klant X mijn mails wel / waarom kreeg klant X geen mail'. Geeft geen e-mailadressen of telefoonnummer. Niet voor wanneer we ze voor het laatst spraken (contacts.timeline) of of één mail is aangekomen (email.status).",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ clientId: clientIdField }),
  run: async (input) => {
    const r = await clientReachability(input.clientId);
    if (!r) throw new Error("deze klant bestaat niet (meer)");
    const channels =
      [r.portalAccess && "portaal", r.push && "push", r.email && `e-mail (${r.emailRecipientCount})`]
        .filter(Boolean)
        .join(", ") || "geen kanaal";
    const missed = r.nietVerstuurd.map(({ mail, waarom }) => `${mail} (${waarom})`).join("; ");
    const back = r.nietAangekomen.length > 0 ? ` ⚠ ${r.nietAangekomen.length} mail(s) niet aangekomen, de laatste: ${r.nietAangekomen[0]!.mail}.` : "";
    return { data: r, summary: `${r.client.name} bereikbaar via: ${channels}.${missed && ` Gaat niet: ${missed}.`}${back}` };
  },
});

export const clientsShiftTemplates = defineTool({
  name: "clients.shift_templates",
  title: "Vaste diensten van een klant",
  description:
    "De vaste diensten van één klant die steeds terugkomen: rol, aantal, welke dag en welke tijden. Voor 'welke vaste diensten heeft klant X'. Niet voor diensten die al op een datum gepland staan (shifts.find).",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ clientId: clientIdField }),
  run: async (input) => {
    const { templates } = await clientMyTemplates(input.clientId);
    const summary =
      templates.length === 0
        ? "Deze klant heeft geen vaste diensten ingesteld."
        : `${templates.length} vaste dienst(en): ${templates
            .map((t) => `${t.role} (${t.pattern})`)
            .join("; ")}.`;
    return { data: { templates }, summary };
  },
});
