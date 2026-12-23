/**
 * shifts.update (AI reality-audit gap #1) — "zet die dienst een uur later" / "maak er 2
 * plekken van" / "verander de rol naar sous-chef" / "pas het tarief aan". Wraps the SAME
 * domain updateShift() as the page (one verb, one function). Confirm-gated. Refuses once a chef is
 * confirmed, and when a chef who said yes would get another shift than they said yes to: that
 * choice is made on the page. For a NEW shift use shifts.create.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { mustReadTime, shiftIdField, showTime, timeField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { placements, shifts } from "@/lib/db/schema";
import { changesInWords } from "@/lib/domain/shift-changes";
import { newsInWords } from "@/lib/domain/shift-news";
import { updateShift, SHIFT_ROLE_VALUES, type ShiftRole } from "@/lib/domain/shifts";

const euro = (cents: number) => `€${(cents / 100).toLocaleString("nl-NL", { minimumFractionDigits: 2 })}`;

export const shiftsUpdate = defineTool({
  name: "shifts.update",
  title: "Dienst wijzigen",
  description:
    "Past een BESTAANDE dienst aan: tijden, functie, aantal plekken, tarieven, plaats, adres of kenmerken. Geef alleen de velden die veranderen. Kan alleen zolang er nog GEEN chef bevestigd is, en niet als een chef al ja zei op andere tijden, een ander adres, een andere functie of een hoger tarief. Dan doet iemand van kantoor het op de pagina 'Dienst wijzigen'. Een chef die nog niet heeft geantwoord, krijgt een nieuw voorstel. Een verzoek van een klant blijft hierna open staan (clients.decide_shift_request). Voor 'zet die dienst een uur later / maak er 2 plekken van'. Niet voor een nieuwe dienst (shifts.create) en niet om een dienst af te zeggen: dat doet iemand op de dienstpagina. Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    shiftId: shiftIdField,
    startsAt: timeField("Nieuwe begintijd").optional(),
    endsAt: timeField("Nieuwe eindtijd").optional(),
    roleNeeded: z.enum(SHIFT_ROLE_VALUES as [ShiftRole, ...ShiftRole[]]).optional().describe("Nieuwe functie"),
    headcount: z.number().int().min(1).max(20).optional().describe("Nieuw aantal plekken"),
    clientRateCents: z.number().int().min(0).optional().describe("Wat de klant per uur betaalt, in centen (€45 = 4500)"),
    chefRateCents: z.number().int().min(0).optional().describe("Wat de chef per uur verdient, in centen (€28 = 2800)"),
    city: z.string().optional().describe("Nieuwe plaats van de dienst"),
    location: z.string().optional().describe("Nieuw adres van de dienst"),
    // Kenmerken van de dienst. Een veld dat je niet meestuurt blijft ongemoeid —
    // dit wist nooit iets wat er al stond.
    dressCode: z.string().max(200).optional().describe("Kledingeis."),
    languageRequired: z.string().max(100).optional().describe("Vereiste taal."),
    minExperience: z.number().int().min(0).max(40).optional().describe("Minimale ervaring in jaren."),
    kitchenType: z.string().max(100).optional().describe("Keukentype."),
    soloOrTeam: z.enum(["solo", "team"]).optional().describe("Werkt de chef alleen of in een team"),
    serviceStyle: z.enum(["prep", "live", "buffet", "fine_dining"]).optional().describe("Servicestijl"),
    parkingAvailable: z.boolean().optional().describe("Is er parkeergelegenheid"),
    mealIncluded: z.boolean().optional().describe("Krijgt de chef een maaltijd"),
    startFlexible: z.boolean().optional().describe("Mag de starttijd schuiven"),
  }),
  describeAction: (i) => {
    const parts: string[] = [];
    if (i.startsAt) parts.push(`start → ${showTime(i.startsAt)}`);
    if (i.endsAt) parts.push(`eind → ${showTime(i.endsAt)}`);
    if (i.roleNeeded) parts.push(`rol → ${i.roleNeeded}`);
    if (i.headcount != null) parts.push(`plekken → ${i.headcount}`);
    if (i.clientRateCents != null) parts.push(`klanttarief → ${euro(i.clientRateCents)}`);
    if (i.chefRateCents != null) parts.push(`cheftarief → ${euro(i.chefRateCents)}`);
    if (i.city != null) parts.push(`stad → ${i.city}`);
    if (i.location != null) parts.push(`locatie → ${i.location}`);
    // Kenmerken horen ook in de bevestigingszin: "wijzig de kledingeis" moet zichtbaar
    // zijn in wat je goedkeurt, anders keur je een lege wijziging goed.
    if (i.dressCode != null) parts.push(`kledingeis → ${i.dressCode}`);
    if (i.languageRequired != null) parts.push(`taal → ${i.languageRequired}`);
    if (i.minExperience != null) parts.push(`min. ervaring → ${i.minExperience} jaar`);
    if (i.kitchenType != null) parts.push(`keuken → ${i.kitchenType}`);
    if (i.soloOrTeam != null) parts.push(`${i.soloOrTeam === "solo" ? "solo" : "in een team"}`);
    if (i.serviceStyle != null) parts.push(`stijl → ${i.serviceStyle}`);
    if (i.parkingAvailable != null) parts.push(i.parkingAvailable ? "parkeren beschikbaar" : "geen parkeren");
    if (i.mealIncluded != null) parts.push(i.mealIncluded ? "maaltijd inbegrepen" : "geen maaltijd");
    if (i.startFlexible != null) parts.push(i.startFlexible ? "flexibele start" : "vaste start");
    return `Dienst ${i.shiftId} wijzigen: ${parts.length ? parts.join(" · ") : "(geen velden opgegeven)"}.`;
  },
  run: async (input, ctx) => {
    const { shiftId, startsAt, endsAt, ...rest } = input;
    const page = `/admin/business/shifts/${shiftId}/bewerken`;
    const [shift] = await db.select({ updatedAt: shifts.updatedAt }).from(shifts).where(eq(shifts.id, shiftId));
    const refused = (error: string) => ({ data: { ok: false, error, page }, summary: `Niet gelukt: ${error}` });
    if (!shift) return refused("Deze dienst bestaat niet (meer).");
    const booked = await db.$count(
      placements,
      and(eq(placements.shiftId, shiftId), eq(placements.status, "confirmed")),
    );
    if (booked > 0) {
      return refused(
        `Er is al een chef bevestigd voor deze dienst. Wijzig hem op ${page}: daar kies je per chef of je opnieuw vraagt of dat die al akkoord is.`,
      );
    }
    const res = await updateShift({
      shiftId,
      actorUserId: ctx.actor.requestedByUserId,
      seenAt: shift.updatedAt,
      set: {
        ...rest,
        startsAt: startsAt ? mustReadTime(startsAt) : undefined,
        endsAt: endsAt ? mustReadTime(endsAt) : undefined,
      },
    });
    if (!res.ok) return refused(res.choiceFor ? `${res.error} Dat doe je op ${page}.` : res.error);
    const changed = changesInWords(res.changed);
    return {
      data: { ok: true, shiftId, changed },
      summary: changed.length
        ? [`Dienst aangepast (${changed.join(", ")}).`, newsInWords(res.news), `Bekijk: /admin/business/shifts/${shiftId}`]
            .filter(Boolean)
            .join(" ")
        : "Geen wijzigingen — de waarden waren al zo.",
    };
  },
});
