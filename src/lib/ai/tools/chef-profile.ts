/**
 * Chef deep-dive tools — the assistant's "tell me about this chef" reads. They wrap the
 * hardened Chef-360 domain readers (via the chef-profile read-model), so every number is
 * real and matches the admin chef page. Read-only, no confirmation. The brain resolves a
 * name to a chefId with chefs.find first, then drills in here.
 */
import { z } from "zod";

import { cvProfilingEnabled } from "@/lib/ai/config";
import { countFailedCv, extractChefProfileFromCv } from "@/lib/ai/read-model/chef-cv-extract";
import { chefIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import {
  chefWorkSummary,
  chefFeedback,
  chefTrends,
  chefProfileCompleteness,
  chefReachability,
} from "@/lib/ai/read-model/chef-profile";
import {
  SUGGESTION_FIELD_LABEL,
  listPendingSuggestions,
  writeCvSuggestions,
} from "@/lib/domain/profile-suggestions";
import { createProfileDataRequest, DATA_FIELDS, FIELD_LABELS } from "@/lib/domain/profile-data-requests";
import { getLegacyChefProfile } from "@/lib/domain/chef-legacy-profile";

export const chefsWorkSummary = defineTool({
  name: "chefs.work_summary",
  title: "Trackrecord van een chef",
  description:
    "Het trackrecord van één chef in cijfers: gewerkte uren, afgeronde en komende diensten, betrouwbaarheid (voorgesteld, geaccepteerd, afgewezen, geannuleerd, no-show), gemiddelde beoordeling, en bij welke klanten en segmenten hij het meest werkt. De uren uit het oude systeem staan er apart bij. Voor 'hoeveel uur werkte chef X / is hij betrouwbaar'. Niet voor wat er over hem genoteerd is (chefs.dossier), wat klanten schreven (chefs.feedback) of hoe hij zich de laatste weken ontwikkelt (chefs.trends).",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const data = await chefWorkSummary(input.chefId);
    if (!data) throw new Error("deze chef bestaat niet (meer)");
    const rating =
      data.averageRating != null ? `${data.averageRating}★ (${data.ratingCount})` : "nog geen beoordeling";
    // Migrated track record — for the 204 overgezette chefs this system has no placements
    // yet, so reporting "0 uur" would be true about the database and false about the chef.
    const legacy = await getLegacyChefProfile(input.chefId);
    const legacyTxt = legacy
      ? ` In het oude systeem: ±${legacy.urenGewerkt} uur bij ${legacy.klanten} klant(en)${legacy.beoordeling != null ? `, beoordeling ${legacy.beoordeling}/10 (${legacy.beoordelingen}×, schaal oude systeem)` : ""}.`
      : "";
    return {
      data: { ...data, oudeSysteem: legacy },
      summary: `${data.chef.name}: ${data.totalHoursWorked} uur gewerkt over ${data.completedShifts} afgeronde dienst(en) in dit systeem, ${data.upcomingShifts} komend, ${rating}.${legacyTxt}`,
    };
  },
});

export const chefsFeedback = defineTool({
  name: "chefs.feedback",
  title: "Beoordelingen van een chef",
  description:
    "De beoordelingen die klanten aan één chef gaven: sterren, tags en opmerkingen (de meest recente), plus de tags die het vaakst terugkomen. Voor 'wat zeggen klanten over chef X'. Intern: niet doorgeven aan een chef of klant. Niet voor kwaliteit over alle chefs heen (ratings.trends).",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const data = await chefFeedback(input.chefId);
    if (!data) throw new Error("deze chef bestaat niet (meer)");
    const summary =
      data.recent.length === 0
        ? `Nog geen beoordelingen voor ${data.chef.name}.`
        : `${data.recent.length} recente beoordeling(en) voor ${data.chef.name}${
            data.topTags.length ? ` — vaakst: ${data.topTags.slice(0, 3).map((t) => t.tag).join(", ")}` : ""
          }.`;
    return { data, summary };
  },
});

export const chefsTrends = defineTool({
  name: "chefs.trends",
  title: "Hoe een chef zich ontwikkelt",
  description:
    "Hoe één chef zich de laatste weken ontwikkelt: kans op afhaken (geen, laag, let op, verhoogd) met de redenen, dagen sinds hij voor het laatst werkte, acceptatiegraad en beoordeling over 28 dagen, en het verschil van de laatste 7 dagen met de 7 dagen ervoor in uren, tariefmarge en diensten. Voor 'dreigt chef X af te haken / hoe ontwikkelt hij zich'. Niet voor de lijst van alle stilgevallen chefs (chefs.at_risk) of het totaal van zijn werk (chefs.work_summary).",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const data = await chefTrends(input.chefId);
    if (!data) throw new Error("deze chef bestaat niet (meer)");
    const churnNl: Record<string, string> = {
      none: "geen signaal",
      low: "laag",
      watch: "let op",
      elevated: "verhoogd",
    };
    return {
      data,
      summary: `${data.chef.name}: churn-risico ${churnNl[data.churn.level] ?? data.churn.level}${
        data.churn.reasons.length ? ` (${data.churn.reasons.join(", ")})` : ""
      }.`,
    };
  },
});

export const chefsProfileCompleteness = defineTool({
  name: "chefs.profile_completeness",
  title: "Profielvolledigheid van een chef",
  description:
    "Hoe compleet het profiel van één chef is om hem te kunnen voorstellen: een score van 0 tot 100 en welke velden ontbreken (vakniveau, stad, tarief, contact, segmenten, ervaring). Voor 'waarom kan ik chef X nog niet goed voorstellen / wat mist zijn profiel'. Niet voor de verplichte gegevens om te werken en betaald te worden, zoals BSN, IBAN en ID (onboarding.missing).",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const data = await chefProfileCompleteness(input.chefId);
    if (!data) throw new Error("deze chef bestaat niet (meer)");
    const miss = data.missingCritical.length ? ` Mist nog: ${data.missingCritical.join(", ")}.` : "";
    return { data, summary: `${data.chef.name}: profiel ${data.score}% (${data.label}).${miss}` };
  },
});

export const chefsEnrichFromCv = defineTool({
  name: "chefs.enrich_from_cv",
  title: "Profiel verrijken uit CV",
  description:
    "Leest het CV dat een chef heeft geüpload en zet voorstellen klaar voor zijn profiel (vakniveau, segmenten, specialiteiten, talen, ervaring). Iemand van kantoor kijkt ze na op de chefpagina: er verandert niets vanzelf en niemand krijgt een mail. Voor 'vul het profiel van chef X aan op basis van zijn CV'. Niet om te zien welke voorstellen al klaarstaan (chefs.pending_cv_suggestions) of om de chef zelf iets te vragen (chefs.request_profile_data).",
  // 'self': writes only internal staging rows for review — no third-party send,
  // no money, no chef-visible change. Nothing is applied until the owner accepts.
  risk: "self",
  permission: { resource: "chefs", action: "write" },
  input: z.object({
    chefId: chefIdField,
    again: z.boolean().optional().describe("Alleen true als de gebruiker een CV dat al gelezen is nog eens wil laten lezen"),
  }),
  run: async (input, ctx) => {
    if (!cvProfilingEnabled()) {
      return {
        data: { enabled: false },
        summary: "CV-profielverrijking staat nog uit (CV_AI_PROFILING_ENABLED).",
      };
    }
    const extract = await extractChefProfileFromCv(input.chefId, { again: input.again });
    if (!extract.ok) {
      if (extract.reason === "failed") throw new Error(extract.message);
      return { data: { gelezen: false }, summary: extract.message };
    }
    const { written, diffs } = await writeCvSuggestions(input.chefId, extract, ctx.actor.requestedByUserId).catch(async (err: unknown) => {
      // The answer was paid for and is lost, so this was a try too.
      await countFailedCv(input.chefId, extract.documentId);
      throw err;
    });
    if (written === 0) {
      return {
        data: { written: 0, confidence: extract.confidence },
        summary: "CV gelezen — geen nieuwe profielsuggesties (alles is al ingevuld).",
      };
    }
    const fields = diffs.map((d) => SUGGESTION_FIELD_LABEL[d.field] ?? d.field).join(", ");
    return {
      data: { written, diffs, confidence: extract.confidence },
      summary: `${written} voorstel(len) klaar voor review (${fields}). Bekijk en keur goed op de chef-pagina.`,
    };
  },
});

export const chefsReachability = defineTool({
  name: "chefs.reachability",
  title: "Of een chef te bereiken is via WhatsApp of push",
  description:
    "Langs welke wegen één chef te bereiken is: in de app, met een pushbericht, via WhatsApp en per e-mail, elk ja of nee. Voor 'kan ik chef X via WhatsApp of push bereiken'. Geeft geen telefoonnummer of e-mailadres. Niet voor wanneer we hem voor het laatst spraken (contacts.timeline).",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const r = await chefReachability(input.chefId);
    if (!r) throw new Error("deze chef bestaat niet (meer)");
    const channels =
      [r.inApp && "in-app", r.push && "push", r.whatsapp && "WhatsApp", r.email && "e-mail"]
        .filter(Boolean)
        .join(", ") || "geen kanaal";
    return { data: r, summary: `${r.chef.name} bereikbaar via: ${channels}.` };
  },
});

export const chefsPendingCvSuggestions = defineTool({
  name: "chefs.pending_cv_suggestions",
  title: "Openstaande CV-profielsuggesties",
  description:
    "De voorstellen uit het CV van één chef die nog op een beslissing wachten (vakniveau, segmenten, specialiteiten, talen, ervaring). Er is nog niets van overgenomen. Voor 'welke CV-voorstellen wachten nog voor chef X'. Niet om een CV te laten lezen (chefs.enrich_from_cv) en niet voor wijzigingen die de chef zelf aanvroeg (chefs.list_profile_changes).",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const list = await listPendingSuggestions(input.chefId);
    const summary =
      list.length === 0
        ? "Geen openstaande CV-suggesties voor deze chef."
        : `${list.length} openstaande suggestie(s): ${list.map((s) => SUGGESTION_FIELD_LABEL[s.field] ?? s.field).join(", ")}. Er is nog niets van overgenomen.`;
    return {
      data: {
        count: list.length,
        suggestions: list.map((s) => ({
          suggestionId: s.id,
          veld: SUGGESTION_FIELD_LABEL[s.field] ?? s.field,
          voorstel: s.proposedValue,
          vertrouwen: s.confidence,
        })),
      },
      summary,
    };
  },
});

const fieldNames = (fields: string[]) => fields.map((field) => FIELD_LABELS[field]).join(", ");

export const chefsRequestProfileData = defineTool({
  name: "chefs.request_profile_data",
  title: "Ontbrekende chef-gegevens opvragen",
  description:
    "Vraagt één chef om gegevens aan te vullen die jij kiest. Met channel 'email' krijgt de chef een mail met die lijst en een link naar zijn eigen pagina, achter de login: dat kan alleen als hij al kan inloggen. Met 'whatsapp' gaat er niets uit: het verzoek wordt alleen genoteerd en iemand van kantoor appt zelf. Kijk eerst met chefs.profile_completeness of onboarding.missing wat er mist en noem precies die velden. Niet om in één keer alles te vragen wat verplicht is en nog mist (onboarding.request_missing).",
  risk: "outbound",
  permission: { resource: "chefs", action: "write" },
  input: z.object({
    chefId: chefIdField,
    fields: z
      .array(z.enum(DATA_FIELDS))
      .min(1, "geef minstens één veld op dat je opvraagt")
      .describe("De gegevens die de chef moet aanvullen, met de namen die de twee lees-tools geven"),
    channel: z.enum(["email", "whatsapp"]).optional().describe("email = de chef krijgt een mail, whatsapp = alleen genoteerd. Standaard email"),
  }),
  describeAction: (input) =>
    input.channel === "whatsapp"
      ? `Noteren dat chef ${input.chefId} dit moet aanvullen: ${fieldNames(input.fields)}. Er gaat niets naar de chef.`
      : `Chef ${input.chefId} per e-mail vragen om aan te vullen: ${fieldNames(input.fields)}.`,
  run: async (input, ctx) => {
    const res = await createProfileDataRequest({
      chefId: input.chefId,
      requestedFields: input.fields,
      channel: input.channel ?? "email",
      createdBy: ctx.actor.requestedByUserId,
    });
    if (!res.ok) throw new Error(res.error);
    return {
      data: { id: res.id, fields: res.fields },
      summary:
        input.channel === "whatsapp"
          ? "Het verzoek is genoteerd. Er is niets verstuurd: app de chef zelf."
          : `Verzoek verstuurd — de chef is gevraagd om dit aan te vullen: ${fieldNames(res.fields)}.`,
    };
  },
});
