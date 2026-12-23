/**
 * shifts.create (wave PR-8) — "maak een dienst aan voor vrijdag bij Okura". Confirm-gated:
 * the model PREPARES the shift, Maarten clicks ja. Wraps the SAME domain createShift() the
 * /admin/business/shifts/new page calls — one verb, one function.
 */
import { z } from "zod";

import { MAX_ORDER_NUMBER } from "@/lib/domain/invoice-lines";
import { placeInWords } from "@/lib/domain/shift-defaults";
import { createShift, SHIFT_ROLE_VALUES, type ShiftRole } from "@/lib/domain/shifts";
import { formatDutchDateTime } from "@/lib/dutch-time";
import { clientIdField, mustReadTime, showTime, timeField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";

export const shiftsCreate = defineTool({
  name: "shifts.create",
  title: "Dienst aanmaken",
  description:
    "Maakt een nieuwe dienst aan voor een klant. De dienst komt als 'open' in de planning; stel daarna chefs voor met shifts.suggest_chefs. Adres, contactpersoon op de werkplek en kledingeis komen vanzelf van de klant: geef ze alleen als ze voor deze dienst anders zijn. Niemand krijgt bericht. Voor 'maak vrijdag een dienst aan bij hotel X'. Niet om een bestaande dienst te veranderen (shifts.update). Een aanvraag uit de inbox blijft hierna open staan: die verwerkt iemand van kantoor met 'Maak dienst' op de aanvraag. Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    clientId: clientIdField,
    startsAt: timeField("Begintijd"),
    endsAt: timeField("Eindtijd"),
    roleNeeded: z.enum(SHIFT_ROLE_VALUES as [ShiftRole, ...ShiftRole[]]).describe("Welke functie er nodig is"),
    headcount: z.number().int().min(1).max(20).optional().describe("Aantal chefs. Standaard 1"),
    city: z.string().optional().describe("Plaats van de dienst. Geef die bij elk adres dat je geeft, en als de plaats anders is dan bij de klant"),
    location: z.string().optional().describe("Adres van de dienst. Alleen als het anders is dan bij de klant"),
    onsiteContactName: z.string().max(200).optional().describe("Bij wie de chef zich meldt. Alleen als dat voor deze dienst iemand anders is"),
    onsiteContactPhone: z.string().max(40).optional().describe("Telefoonnummer van die persoon"),
    clientReference: z.string().max(MAX_ORDER_NUMBER).optional().describe("Ordernummer van de klant, voor op de factuur"),
    notes: z.string().max(2000).optional().describe("Notitie voor kantoor. Alleen intern."),
    chefVisibleNotes: z
      .string()
      .max(2000)
      .optional()
      .describe("Notitie voor de chef: komt in de uitnodiging en bij de dienst te staan. Nooit iets interns."),
    // Kenmerken: wat de chef vooraf wil weten. Optioneel — een klant die niets
    // eist, eist niets; een leeg veld is geen "nee".
    dressCode: z.string().max(200).optional().describe("Kledingeis, bv. 'zwart uniform, eigen messen'."),
    languageRequired: z.string().max(100).optional().describe("Vereiste taal, bv. 'Nederlands' of 'Engels'."),
    minExperience: z.number().int().min(0).max(40).optional().describe("Minimale ervaring in jaren."),
    kitchenType: z.string().max(100).optional().describe("Keukentype, bv. 'à la carte' of 'banqueting'."),
    soloOrTeam: z.enum(["solo", "team"]).optional().describe("Werkt de chef alleen of in een team."),
    serviceStyle: z.enum(["prep", "live", "buffet", "fine_dining"]).optional().describe("Servicestijl."),
    parkingAvailable: z.boolean().optional().describe("Is er parkeergelegenheid."),
    mealIncluded: z.boolean().optional().describe("Krijgt de chef een maaltijd."),
    startFlexible: z.boolean().optional().describe("Mag de starttijd schuiven."),
  }),
  describeAction: (i) =>
    `Nieuwe dienst aanmaken: ${i.roleNeeded}${(i.headcount ?? 1) > 1 ? ` ×${i.headcount}` : ""} van ${showTime(i.startsAt)} tot ${showTime(i.endsAt)} voor klant ${i.clientId}${i.city ? ` (${i.city})` : ""}.` +
    (i.location ? ` Adres: ${i.location}.` : "") +
    (i.onsiteContactName || i.onsiteContactPhone
      ? ` Melden bij: ${[i.onsiteContactName, i.onsiteContactPhone].filter(Boolean).join(", ")}.`
      : "") +
    (i.clientReference ? ` Ordernummer: ${i.clientReference}.` : "") +
    (i.chefVisibleNotes ? ` De chef leest: "${i.chefVisibleNotes}".` : "") +
    (i.notes ? ` Voor kantoor: "${i.notes}".` : ""),
  run: async (input, ctx) => {
    const startsAt = mustReadTime(input.startsAt);
    const res = await createShift({
      clientId: input.clientId,
      startsAt,
      endsAt: mustReadTime(input.endsAt),
      roleNeeded: input.roleNeeded,
      headcount: input.headcount,
      city: input.city ?? null,
      location: input.location ?? null,
      onsiteContact: { name: input.onsiteContactName, phone: input.onsiteContactPhone },
      clientReference: input.clientReference ?? null,
      notes: input.notes ?? null,
      chefVisibleNotes: input.chefVisibleNotes ?? null,
      dressCode: input.dressCode ?? null,
      languageRequired: input.languageRequired ?? null,
      minExperience: input.minExperience ?? null,
      kitchenType: input.kitchenType ?? null,
      soloOrTeam: input.soloOrTeam ?? null,
      serviceStyle: input.serviceStyle ?? null,
      parkingAvailable: input.parkingAvailable ?? null,
      mealIncluded: input.mealIncluded ?? null,
      startFlexible: input.startFlexible ?? null,
      createdBy: ctx.actor.requestedByUserId,
    });
    if (!res.ok) return { data: res, summary: `Niet gelukt: ${res.error}` };
    const { shiftId, client, location, city, noAddress } = res;
    return {
      data: { ok: true, shiftId, client, location, city },
      summary: `Dienst aangemaakt bij ${client} (${formatDutchDateTime(startsAt)}). ${noAddress ?? `Adres: ${placeInWords({ location, city })}.`} Bekijk: /admin/business/shifts/${shiftId} — zal ik chefs voorstellen?`,
    };
  },
});
