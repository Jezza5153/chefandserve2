/**
 * shifts.update (AI reality-audit gap #1) — "zet die dienst een uur later" / "maak er 2
 * plekken van" / "verander de rol naar sous-chef" / "pas het tarief aan". Wraps the SAME
 * domain updateShift() as the page (one verb, one function). Confirm-gated.
 *
 * A chef who said yes to something that changes is asked again, and only when the card named that
 * chef: `askAgain` holds the names that stood on it. That somebody spoke to a chef who is fine with
 * it, and a reason to go on when something stands in the way, are for the page. For a NEW shift use
 * shifts.create.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";

import { mustReadTime, shiftIdField, showTime, timeField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { shifts } from "@/lib/db/schema";
import { MAX_ORDER_NUMBER } from "@/lib/domain/invoice-lines";
import { changesInWords } from "@/lib/domain/shift-changes";
import { clientDefaults, contactOnShift, flat } from "@/lib/domain/shift-defaults";
import { newsInWords } from "@/lib/domain/shift-news";
import {
  CONTACT_CHANGED,
  previewShiftChange,
  SHIFT_ROLE_VALUES,
  updateShift,
  type ShiftRole,
} from "@/lib/domain/shifts";

const euro = (cents: number) => `€${(cents / 100).toLocaleString("nl-NL", { minimumFractionDigits: 2 })}`;

const changeInput = z.object({
  shiftId: shiftIdField,
  startsAt: timeField("Nieuwe begintijd").optional(),
  endsAt: timeField("Nieuwe eindtijd").optional(),
  roleNeeded: z.enum(SHIFT_ROLE_VALUES as [ShiftRole, ...ShiftRole[]]).optional().describe("Nieuwe functie"),
  headcount: z.number().int().min(1).max(20).optional().describe("Nieuw aantal plekken"),
  clientRateCents: z.number().int().min(0).optional().describe("Wat de klant per uur betaalt, in centen (€45 = 4500)"),
  chefRateCents: z.number().int().min(0).optional().describe("Wat de chef per uur verdient, in centen (€28 = 2800)"),
  city: z.string().optional().describe("Nieuwe plaats van de dienst"),
  location: z.string().optional().describe("Nieuw adres van de dienst"),
  onsiteContactName: z.string().max(200).optional().describe("Bij wie de chef zich meldt, voor deze dienst"),
  onsiteContactPhone: z.string().max(40).optional().describe("Telefoonnummer van die persoon"),
  clientReference: z.string().max(MAX_ORDER_NUMBER).optional().describe("Ordernummer van de klant, voor op de factuur"),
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
  askAgain: z
    .string()
    .optional()
    .describe("Laat leeg. Hier komen de namen van de chefs die al ja zeiden en opnieuw worden gevraagd, zoals ze op de kaart staan."),
});
type ChangeInput = z.infer<typeof changeInput>;

const editPage = (shiftId: string) => `/admin/business/shifts/${shiftId}/bewerken`;
/** Sorted: the order in which the database gives them does not make it another card. */
export const namesOf = (people: { name: string }[]) => people.map((p) => p.name).sort().join(", ");

/**
 * What the input asks and what that comes to. The card and the tool read it with this same function,
 * so what is shown is what is saved.
 */
export async function readShiftChange(input: ChangeInput) {
  const { shiftId, startsAt, endsAt, onsiteContactName, onsiteContactPhone, clientReference, ...rest } = input;
  delete rest.askAgain; // names for the card, not a field of the shift
  const change = {
    shiftId,
    set: {
      ...rest,
      clientReference: clientReference === undefined ? undefined : flat(clientReference),
      startsAt: startsAt ? mustReadTime(startsAt) : undefined,
      endsAt: endsAt ? mustReadTime(endsAt) : undefined,
    },
    // Another name with no number: the number that is there belongs to somebody else.
    onsiteContact: onsiteContactName
      ? { name: onsiteContactName, phone: onsiteContactPhone }
      : onsiteContactPhone
        ? { name: await contactName(shiftId), phone: onsiteContactPhone }
        : undefined,
  };
  const plan = await previewShiftChange(change);
  if (!plan.ok || plan.saidYes.length === 0 || !plan.notAgain) return { change, plan };
  const names = namesOf(plan.saidYes);
  const one = plan.saidYes.length === 1;
  const error = `${names} ${one ? "heeft" : "hebben"} ja gezegd op de dienst zoals die nu is. Opnieuw vragen kan niet: ${plan.notAgain}. Bel eerst, en wijzig de dienst daarna op de pagina 'Dienst wijzigen': ${editPage(shiftId)}. Daar kies je per chef dat die akkoord is.`;
  return { change, plan: { ok: false as const, error } };
}

async function contactName(shiftId: string): Promise<string | null> {
  const [shift] = await db.select().from(shifts).where(eq(shifts.id, shiftId));
  const usual = shift && (await clientDefaults(shift.clientId));
  return usual ? contactOnShift(shift, usual.contact).name : null;
}

export const shiftsUpdate = defineTool({
  name: "shifts.update",
  title: "Dienst wijzigen",
  description:
    "Past een BESTAANDE dienst aan: tijden, functie, aantal plekken, tarieven, plaats, adres, contactpersoon, ordernummer of kenmerken. Geef alleen de velden die veranderen. Een chef die al ja zei op andere tijden, een ander adres, een andere functie of een hoger tarief, wordt opnieuw gevraagd en staat tot het nieuwe ja niet vast. Op de kaart staat wie dat zijn. Kan opnieuw vragen niet, dan hoor je waarom en doet iemand van kantoor het op de pagina 'Dienst wijzigen'. Een chef die nog niet heeft geantwoord, krijgt een nieuw voorstel. Een verzoek van een klant blijft hierna open staan (clients.decide_shift_request). Voor 'zet die dienst een uur later / maak er 2 plekken van'. Niet voor een nieuwe dienst (shifts.create) en niet om een dienst af te zeggen: dat doet iemand op de dienstpagina. Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: changeInput,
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
    if (i.onsiteContactName || i.onsiteContactPhone) {
      parts.push(`melden bij → ${[i.onsiteContactName, i.onsiteContactPhone].filter(Boolean).join(", ")}`);
    }
    if (i.clientReference != null) parts.push(`ordernummer → ${i.clientReference}`);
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
    return `Dienst ${i.shiftId} wijzigen: ${parts.length ? parts.join(" · ") : "(geen velden opgegeven)"}.${i.askAgain ? ` Opnieuw gevraagd: ${i.askAgain}.` : ""}`;
  },
  run: async (input, ctx) => {
    const { shiftId } = input;
    const refused = (error: string) => ({
      data: { ok: false, error, page: editPage(shiftId) },
      summary: `Niet gelukt: ${error}`,
    });
    const { change, plan } = await readShiftChange(input);
    if (!plan.ok) return refused(plan.error);
    const again = namesOf(plan.saidYes);
    if (again && again !== input.askAgain) {
      return refused(`er is niets gewijzigd. Hiervoor moet een nieuw ja komen van ${again}, en dat stond niet op de kaart. Zet de wijziging opnieuw klaar.`);
    }
    const res = await updateShift({
      ...change,
      actorUserId: ctx.actor.requestedByUserId,
      seenAt: plan.before.updatedAt,
      chefs: Object.fromEntries(plan.saidYes.map((p) => [p.id, "ask_again" as const])),
    });
    if (!res.ok) return refused(res.choiceFor || res.findings ? `${res.error} Dat doe je op ${editPage(shiftId)}.` : res.error);
    const changed = [...changesInWords(res.changed), ...(res.contactChanged ? [CONTACT_CHANGED] : [])];
    return {
      data: { ok: true, shiftId, changed, askedAgain: res.askedAgain },
      summary: changed.length
        ? [
            `Dienst aangepast (${changed.join(", ")}).`,
            again && `Opnieuw gevraagd: ${again}. Tot er een nieuw ja is, staat dat niet vast.`,
            newsInWords(res.news),
            `Bekijk: /admin/business/shifts/${shiftId}`,
          ]
            .filter(Boolean)
            .join(" ")
        : "Geen wijzigingen — de waarden waren al zo.",
    };
  },
});
