import { segmentEnum } from "@/lib/db/schema";
import { MAX_ORDER_NUMBER } from "@/lib/domain/invoice-lines";
import { SHIFT_CHOICES, type ShiftFields } from "@/lib/domain/shift-changes";
import { SHIFT_ROLE_VALUES } from "@/lib/domain/shifts";
import type { typedFields } from "@/lib/typed-fields";

import { readTypedTime } from "../../typed-time";

/**
 * What somebody typed in `ShiftFields`, or the sentence that says what is wrong.
 *
 * `was` is the shift that is being changed. What the form cannot show, or shows without a choice for
 * it, stays as it is.
 */
export function readShiftForm(
  typed: ReturnType<typeof typedFields>,
  was: ShiftFields | null = null,
): { ok: true; fields: ShiftFields } | { ok: false; error: string } {
  const starts = readTypedTime("Starttijd", typed.text("startsAt"), was?.startsAt);
  const ends = readTypedTime("Eindtijd", typed.text("endsAt"), was?.endsAt);
  const roleNeeded = typed.choice("roleNeeded", "Rol nodig", SHIFT_ROLE_VALUES, true);
  const headcount = typed.whole("headcount", "Aantal personen", 1, 100, true);
  const orderNumber = typed.text("clientReference").replace(/\s+/g, " ");
  if (orderNumber.length > MAX_ORDER_NUMBER && orderNumber !== was?.clientReference) {
    typed.refuse("Ordernummer klant", `dit is te lang. Het mag hooguit ${MAX_ORDER_NUMBER} tekens zijn.`);
  }
  // A value from before there was a list may stay.
  const pick = (field: keyof typeof SHIFT_CHOICES, label: string) => {
    const now = was?.[field];
    return typed.choice(field, label, [...Object.keys(SHIFT_CHOICES[field]), ...(now ? [now] : [])]);
  };
  // Not ticked says nothing about it. Only a real "no" stays a no.
  const ticked = (field: "parkingAvailable" | "mealIncluded" | "startFlexible") =>
    typed.text(field) === "on" ? true : was?.[field] === false ? false : null;

  const rest = {
    segment: typed.choice("segment", "Segment", segmentEnum.enumValues),
    city: typed.text("city") || null,
    location: typed.text("location") || null,
    clientReference: orderNumber || null,
    clientRateCents: typed.rate("clientRateEur", "Tarief klant"),
    chefRateCents: typed.rate("chefRateEur", "Tarief chef"),
    // Empty is empty: a shift without demands does not say "no" to everything.
    dressCode: typed.text("dressCode") || null,
    languageRequired: typed.text("languageRequired") || null,
    minExperience: typed.whole("minExperience", "Minimale ervaring", 0, 70),
    kitchenType: typed.text("kitchenType") || null,
    soloOrTeam: pick("soloOrTeam", "Solo of team"),
    serviceStyle: pick("serviceStyle", "Servicestijl"),
    parkingAvailable: ticked("parkingAvailable"),
    mealIncluded: ticked("mealIncluded"),
    startFlexible: ticked("startFlexible"),
    chefVisibleNotes: typed.text("chefVisibleNotes") || null,
    notes: typed.text("notes") || null,
  };
  if (!starts.at) return { ok: false, error: starts.error };
  if (!ends.at) return { ok: false, error: ends.error };
  const problem = typed.problem();
  if (problem) return { ok: false, error: problem };
  return {
    ok: true,
    fields: { ...rest, startsAt: starts.at, endsAt: ends.at, roleNeeded: roleNeeded!, headcount: headcount! },
  };
}
