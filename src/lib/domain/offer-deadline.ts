/** Until when a chef can say yes to an offer. */
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

/** OFFER_EXPIRY_HOURS from now, and never at once. */
export function offerExpiresAt(now: Date): Date {
  const hours = Math.max(1, Number(env.OFFER_EXPIRY_HOURS) || 24);
  return new Date(now.getTime() + hours * 3_600_000);
}

/** For in a message: "donderdag 1 juli 14:00". Nobody says yes to a shift that has begun. */
export function answerBefore(expiresAt: Date | null, startsAt: Date): string {
  const last = expiresAt && expiresAt < startsAt ? expiresAt : startsAt;
  return `${formatDutchDay(last, { weekday: "long", day: "numeric", month: "long" })} ${formatDutchTime(last)}`;
}
