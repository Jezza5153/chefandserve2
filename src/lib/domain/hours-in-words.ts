/**
 * What the office reads about correcting or voiding hours, the same on the page and on a card of the
 * assistant: what a change does to the amounts, how the difference reaches chef and client, and what
 * is in the way.
 */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, shiftHours } from "@/lib/db/schema";
import type { HoursClaim } from "@/lib/domain/hours-admin";
import {
  correctionReaches,
  correctionsAreTold,
  creditedCents,
  type CorrectionPreview,
  type CorrectionSaved,
} from "@/lib/domain/hours-corrections";
import { hoursCreditedForGood } from "@/lib/domain/invoicing";
import { hoursInPayroll, hoursOnChefInvoice, openHours, sendsInvoices } from "@/lib/domain/payroll";
import { formatDutchTime } from "@/lib/dutch-time";
import { formatEuro, formatWorkedMinutes } from "@/lib/hours-labels";

/** What decides where the difference of a correction goes. */
export type PaidSoFar = {
  employmentType: string | null;
  inPayroll: boolean;
  onChefInvoice: boolean;
  /** The client got these hours back for good, on a credit invoice. */
  creditedForGood: boolean;
};

/**
 * How a change of these hours reaches the chef, as `getPayrollPreview` and the check of a chef's invoice
 * decide it. Hours that went to payroll stay there, also when the chef sends invoices now.
 */
export function chefGetsIt({ employmentType, inPayroll, onChefInvoice }: PaidSoFar): "payroll" | "next-invoice" | "own-invoice" | "with-hours" {
  if (inPayroll) return "payroll";
  if (onChefInvoice) return sendsInvoices(employmentType) ? "next-invoice" : "payroll";
  return employmentType === "zzp" ? "own-invoice" : "with-hours";
}

export const paidSoFarFields = {
  employmentType: chefs.employmentType,
  inPayroll: hoursInPayroll,
  onChefInvoice: hoursOnChefInvoice,
  creditedForGood: hoursCreditedForGood,
};

export async function paidSoFar(hoursId: string): Promise<(PaidSoFar & { id: string; chefId: string }) | null> {
  const [row] = await db
    .select({ id: shiftHours.id, chefId: shiftHours.chefId, ...paidSoFarFields })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .where(eq(shiftHours.id, hoursId));
  return row ?? null;
}

/** What earlier corrections still change for the chef. Payroll settles a new one together with those. */
export async function stillOpenForChef({ id, chefId }: { id: string; chefId: string }): Promise<number> {
  const { afterPayroll, afterInvoice } = await openHours({ chefId });
  return [...afterPayroll, ...afterInvoice].find((c) => c.hoursId === id)?.chefCents ?? 0;
}

export const CORRECTION_REFUSED: Record<Exclude<CorrectionSaved, { ok: true }>["reason"], string> = {
  "not-approved": "Deze uren zijn niet (meer) goedgekeurd. Kijk eerst hoe ze er nu voor staan.",
  "end-before-start": "Het einde moet ná het begin liggen.",
  "nothing-left": "Na de pauze blijft er geen werktijd over. Is er niet gewerkt, zet ze dan op nul.",
  "no-rate": "Vul het cheftarief en het klanttarief in.",
  "nothing-changed": "Er verandert niets. Pas eerst een tijd, de pauze of een tarief aan.",
  "reason-too-short": "Schrijf een reden van minimaal 3 tekens. Zo kan een collega later zien waarom de uren zijn veranderd.",
  "changed-meanwhile": "Er is niets vastgelegd: de bedragen zijn veranderd sinds je ze uitrekende. Kijk nog een keer en leg het dan vast.",
};

/** Who gets a message of a correction, as `correctApprovedHours` sends them. */
export async function whoHearsOf(hoursId: string, creditedForGood: boolean): Promise<string> {
  if (!correctionsAreTold()) return "Chef en klant krijgen hier geen bericht van. Vertel het zelf.";
  const reaches = await correctionReaches(hoursId);
  const missed = [reaches.chef ? "" : "de chef", reaches.client || creditedForGood ? "" : "de klant"].filter(Boolean);
  return [
    creditedForGood
      ? "Verandert er iets voor de chef, dan krijgt de chef bericht. De klant krijgt geen bericht: deze uren zijn definitief gecrediteerd, dus de klant betaalt ze niet."
      : "Chef en klant krijgen hier bericht van, ieder alleen als er voor die kant iets verandert. Jouw reden staat er niet in.",
    ...(missed.length > 0 ? [`Let op. Van ${missed.join(" en ")} hebben we geen e-mailadres en geen account. Vertel het zelf.`] : []),
  ].join(" ");
}

/** Below zero: a correction took something off, and a credit invoice undid that. */
export const creditedText = (cents: number) =>
  cents > 0
    ? `Van het bedrag voor de klant is ${formatEuro(cents)} definitief gecrediteerd.`
    : `Een correctie van ${formatEuro(cents)} voor de klant is met een creditfactuur teruggedraaid.`;

/** Sent back when it is saved: nothing else than what was shown is stored. */
type Shown = { rows: { label: string; was: string; becomes: string }[]; notes: string[]; chefDeltaCents: number; clientDeltaCents: number };

/** What a correction does, for the person who is about to record it. */
export function previewText(
  { before, after, chefDeltaCents, clientDeltaCents, rulesChanged }: CorrectionPreview,
  hours: PaidSoFar,
  stillOpenCents: number,
): Shown {
  const time = (f: typeof after) =>
    f.workedMinutes === 0 ? "niet gewerkt" : `${formatDutchTime(f.startedAt)} – ${formatDutchTime(f.endedAt)}`;
  const row = (label: string, show: (f: typeof after) => string) => ({ label, was: show(before), becomes: show(after) });
  const rows = [
    row("Tijd", time),
    row("Pauze", (f) => `${f.breakMinutes} min`),
    row("Gewerkt", (f) => formatWorkedMinutes(f.workedMinutes)),
    row("Cheftarief per uur", (f) => formatEuro(f.chefRateCents)),
    row("Klanttarief per uur", (f) => formatEuro(f.clientRateCents)),
    row("Toeslag chef", (f) => formatEuro(f.chefSurchargeCents)),
    row("Toeslag klant", (f) => formatEuro(f.clientSurchargeCents)),
  ].filter((r) => r.was !== r.becomes);
  const settledHow = {
    payroll:
      chefDeltaCents + stillOpenCents > 0
        ? `Dat gaat mee met de eerstvolgende payroll-batch${hours.inPayroll ? "" : ", want deze chef stuurt nu geen facturen meer"}.`
        : `${hours.inPayroll ? "De uren zitten al in een payroll-batch." : "De uren staan op een goedgekeurde factuur, maar deze chef stuurt nu geen facturen meer."} Is er te veel betaald, dan wacht dat bij Payroll tot iemand het aanvinkt.`,
    "next-invoice": "Het verschil staat klaar bij de volgende factuur van deze chef.",
    "own-invoice": "Deze chef stuurt zelf een factuur. Spreek af dat het bedrag daarop klopt.",
    "with-hours": "De uren zitten nog in geen payroll-batch. Het verschil gaat vanzelf met de uren mee.",
  }[chefGetsIt(hours)];
  const forChef =
    chefDeltaCents === 0
      ? "Voor de chef verandert er niets aan het bedrag."
      : `Verschil voor de chef: ${formatEuro(chefDeltaCents)}. ${settledHow}`;
  return {
    rows: [
      ...rows,
      row("Chef samen", (f) => formatEuro(f.chefCents)),
      row("Klant samen", (f) => formatEuro(f.clientCents)),
    ],
    notes: [
      forChef,
      clientDeltaCents === 0
        ? "Voor de klant verandert er niets aan het bedrag."
        : `Verschil voor de klant: ${formatEuro(clientDeltaCents)}. ${
            hours.creditedForGood
              ? "Dat komt niet op een factuur: deze uren zijn definitief gecrediteerd en de klant betaalt ze niet. Moet de klant toch iets betalen, zet dat dan zelf als regel op een conceptfactuur."
              : "Dat komt op de eerstvolgende factuur."
          }`,
      ...(creditedCents(before) !== 0 && !hours.creditedForGood
        ? [
            `${creditedText(creditedCents(before))} Dat is al verrekend en telt in dit verschil niet nog een keer mee.${
              before.lastCorrectionId ? " Ging er met een eerdere correctie iets dubbel af, dan is dat hierin rechtgezet." : ""
            }`,
          ]
        : []),
      ...(rulesChanged
        ? ["De toeslagregels zijn veranderd sinds deze uren zijn goedgekeurd. De nieuwe bedragen zijn met de regels van nu."]
        : []),
    ],
    chefDeltaCents,
    clientDeltaCents,
  };
}

/** Why these hours cannot be voided, and what to do first. */
export function claimText(claim: HoursClaim, hours: PaidSoFar): string {
  if (claim.kind === "chef-invoice") {
    const how = chefGetsIt(hours).endsWith("-invoice") ? "met de volgende factuur" : "via Payroll";
    return `Deze uren staan op een goedgekeurde factuur van de chef. Corrigeer de uren, dan wordt het verschil ${how} verrekend.`;
  }
  if (claim.kind === "payroll") {
    return claim.cancellable
      ? "Deze uren zitten in een payroll-batch en worden daarmee uitbetaald. Annuleer eerst die batch bij Payroll, daarna kun je de uren laten vervallen."
      : "Deze uren zitten in een payroll-batch die al is geëxporteerd. Je kunt ze niet meer laten vervallen. Is er niet gewerkt, corrigeer de uren dan naar nul.";
  }
  return claim.cancellable
    ? "Deze uren staan op een conceptfactuur. Annuleer eerst dat concept, daarna kun je de uren laten vervallen."
    : hours.creditedForGood
      ? "Deze uren zijn definitief gecrediteerd: de klant betaalt ze niet. Voor de chef kun je ze nog corrigeren."
      : `Deze uren staan op factuur ${claim.number} en die staat vast. Klopt er iets niet: corrigeer de uren of maak een creditfactuur.`;
}
