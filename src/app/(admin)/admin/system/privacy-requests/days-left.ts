import { amsterdamDayKey, daysBetweenKeys } from "@/lib/dutch-time";

/** Days left to answer a request, in calendar days. 0 is the last day, below 0 is too late. */
export function daysLeft(dueDate: Date): number {
  return daysBetweenKeys(amsterdamDayKey(new Date()), amsterdamDayKey(dueDate));
}

/** Not too late yet, and within a week from today. */
export const isDueSoon = (left: number) => left >= 0 && left <= 7;
