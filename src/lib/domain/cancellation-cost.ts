/**
 * What it costs a client to cancel a shift: the one sum behind the cancel form, the mail to the
 * office and the assistant. Nobody is charged here; the office confirms the costs.
 *
 * The planned hours run from start to end: a shift has no field for a planned break.
 */
import { and, eq } from "drizzle-orm";

import { clientCancellationPercent, FREE_FROM_HOURS, HALF_FROM_HOURS } from "@/lib/company-rules";
import { db } from "@/lib/db/client";
import { placements, shifts } from "@/lib/db/schema";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { computeChefAmountCents, formatEuro, formatWorkedMinutes } from "@/lib/hours-labels";

/** The part a client reads before sending, and what is kept with the request. */
export type ShownCost = {
  /** Null: no chef is confirmed, so the office says whether there are costs. */
  percent: number | null;
  /** Whole cents, without VAT. Null: not known, which is not the same as nothing. */
  cents: number | null;
};

export type CancellationCost = ShownCost & {
  startsAt: Date;
  minutes: number;
  /** The rate per confirmed chef; null when nobody knows it. */
  ratesCents: (number | null)[];
};

export function cancellationCost(args: {
  startsAt: Date;
  endsAt: Date;
  ratesCents: (number | null)[];
  now: Date;
}): CancellationCost {
  const { startsAt, ratesCents } = args;
  const minutes = Math.round((args.endsAt.getTime() - startsAt.getTime()) / 60_000);
  const shift = { startsAt, minutes, ratesCents };
  const percent = clientCancellationPercent(startsAt, args.now);
  if (percent === 0) return { ...shift, percent, cents: 0 };
  if (ratesCents.length === 0) return { ...shift, percent: null, cents: null };
  let cents: number | null = 0;
  for (const rate of ratesCents) {
    if (cents === null || !rate) cents = null;
    else cents += Math.round((computeChefAmountCents(minutes, rate) * percent) / 100);
  }
  return { ...shift, percent, cents };
}

/** For a shift of this client; null when it is not theirs. The rate that was confirmed goes before the one on the shift. */
export async function cancellationCostForShift(
  shiftId: string,
  clientId: string,
  now: Date,
): Promise<CancellationCost | null> {
  const rows = await db
    .select({
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      shiftRate: shifts.clientRateCents,
      placementId: placements.id,
      agreedRate: placements.agreedClientRateCents,
    })
    .from(shifts)
    .leftJoin(placements, and(eq(placements.shiftId, shifts.id), eq(placements.status, "confirmed")))
    .where(and(eq(shifts.id, shiftId), eq(shifts.clientId, clientId)));
  const [shift] = rows;
  if (!shift) return null;
  // No rate at all is sometimes stored as 0.
  const ratesCents = rows.filter((r) => r.placementId).map((r) => r.agreedRate || r.shiftRate || null);
  return cancellationCost({ startsAt: shift.startsAt, endsAt: shift.endsAt, ratesCents, now });
}

/** May a client see what cancelling costs? */
export const cancelCostsShown = () => env.CLIENT_CANCEL_FEE_ENABLED === "true";

/* ----- in words ----------------------------------------------------------- */

export const OFFICE_CONFIRMS = "Kantoor bevestigt de annulering en de kosten.";

const chefCount = (n: number) => `${n} chef${n === 1 ? "" : "s"}`;

/** For the client, in the form and from the assistant. */
export function cancellationCostText(cost: CancellationCost): string {
  const { percent, cents, startsAt, minutes, ratesCents } = cost;
  const before = (hours: number) => {
    const moment = new Date(startsAt.getTime() - hours * 3_600_000);
    return `${formatDutchDay(moment, { weekday: "long", day: "numeric", month: "long" })} om ${formatDutchTime(moment)}`;
  };
  if (percent === null) return "Er is nog geen chef bevestigd. Kantoor laat weten of er kosten zijn.";
  if (percent === 0) return `Nu annuleren is kosteloos. Dat kan tot ${before(FREE_FROM_HOURS)}.`;
  if (cents === null) {
    return `Volgens de voorwaarden is dit ${percent}% van het afgesproken tarief. Kantoor laat het bedrag weten.`;
  }
  const [rate, ...others] = [...new Set(ratesCents)];
  const hours = formatWorkedMinutes(minutes);
  const sum = others.length > 0 ? `het afgesproken tarief voor ${hours}` : `${hours} x ${formatEuro(rate!)}`;
  return [
    `Kosten als je nu annuleert: ${formatEuro(cents)}, exclusief btw.`,
    `Dat is ${percent}% van ${sum}, voor ${chefCount(ratesCents.length)}.`,
    ...(percent < 100 ? [`Vanaf ${before(HALF_FROM_HOURS)} is het 100%.`] : []),
  ].join(" ");
}

/** For the client whose form showed something else than what counts now. */
export const costChangedText = (cost: CancellationCost) =>
  `Je verzoek is nog niet verstuurd: de kosten zijn intussen anders. ${cancellationCostText(cost)} Wil je nog steeds annuleren? Verstuur het verzoek dan opnieuw.`;

/** For the office, about a request that came in: "50%, € 180,00 excl. btw". Null: the client was shown nothing. */
export function shownCostText({ percent, cents }: ShownCost): string | null {
  if (percent === null) return null;
  if (percent === 0) return "kosteloos";
  return `${percent}%, ${cents === null ? "zonder bedrag" : `${formatEuro(cents)} excl. btw`}`;
}

/** What the form says it showed. Undefined: this form showed no costs. */
export function readShownCost(form: FormData): ShownCost | undefined {
  const [percent, cents] = [form.get("shownPercent"), form.get("shownCents")];
  if (percent === null || cents === null) return undefined;
  const read = (value: FormDataEntryValue) => (value === "" ? null : Number(value));
  return { percent: read(percent), cents: read(cents) };
}
