/** What a tap on a day in the availability calendar means. Days are "YYYY-MM-DD". */

/** A period being chosen: `from` is empty until the first day is tapped. */
export type Period = { from: string | null };

export type Tap =
  | { kind: "flip"; day: string }
  | { kind: "from"; day: string }
  | { kind: "block"; days: string[] };

/** `shift` starts a period too, for a computer. The two days may be tapped in either order. */
export function readTap(day: string, period: Period | null, shift: boolean): Tap {
  if (period?.from) {
    const { from } = period;
    return { kind: "block", days: day < from ? daysBetween(day, from) : daysBetween(from, day) };
  }
  if (period || shift) return { kind: "from", day };
  return { kind: "flip", day };
}

function daysBetween(first: string, last: string): string[] {
  const days: string[] = [];
  for (const d = new Date(first); d <= new Date(last); d.setUTCDate(d.getUTCDate() + 1)) {
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}
