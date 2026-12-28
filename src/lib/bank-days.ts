/**
 * The days on which banks carry out a SEPA payment. Pure, days as "2026-12-28".
 *
 * Closed: Saturday and Sunday, New Year's Day, Good Friday, Easter Monday, 1 May and both
 * Christmas days. These are the days of the European payment system, not the Dutch holidays: on
 * King's Day and Ascension Day the money moves, and on Good Friday and 1 May it does not.
 */
import { addDaysToKey, weekdayOfKey } from "@/lib/dutch-time";
import { eerstePaasdag } from "@/lib/surcharges";

const CLOSED_EVERY_YEAR = ["01-01", "05-01", "12-25", "12-26"];

export function isBankDay(day: string): boolean {
  const weekday = weekdayOfKey(day);
  if (weekday === 0 || weekday === 6 || CLOSED_EVERY_YEAR.includes(day.slice(5))) return false;
  const easter = eerstePaasdag(Number(day.slice(0, 4)));
  return day !== addDaysToKey(easter, -2) && day !== addDaysToKey(easter, 1);
}

/** The day itself when the bank works then, and otherwise the first day after it on which it does. */
export function nextBankDay(day: string): string {
  let at = day;
  while (!isBankDay(at)) at = addDaysToKey(at, 1);
  return at;
}
