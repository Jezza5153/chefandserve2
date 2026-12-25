/**
 * What the reader found in a message, as the start of the form for a new shift, with a line at every
 * field that somebody has to look at. A person checks it and saves.
 */
import type { Found, ShiftRead } from "@/lib/ai/read-model/message-reader";
import { endsNextDay } from "@/lib/domain/portal-request-details";
import type { ShiftFields } from "@/lib/domain/shift-changes";
import { placeOfShift, type ClientDefaults } from "@/lib/domain/shift-defaults";
import { addDaysToKey, formatDutchDay, parseDutchDateTime, skippedTimeMessage } from "@/lib/dutch-time";

import type { FieldNote, FieldNotes } from "../_components/ShiftFields";

export type FromMessage = {
  /** What the message says. */
  said: Partial<ShiftFields>;
  /** The same, with what is usual at this client where the message says nothing. */
  fields: Partial<ShiftFields>;
  notes: FieldNotes;
  /** "vrijdag 8 januari", to choose by when there are more. */
  day: string | null;
};

const NOT_THERE: FieldNote = { text: "Stond niet in het bericht." };
const byHand = (said: (string | null)[]): FieldNote => {
  const there = said.filter(Boolean);
  return there.length > 0 ? { text: `In het bericht staat ${there.join(" en ")}. Vul dit zelf in.`, look: true } : NOT_THERE;
};
const quoted = ({ words }: Found<unknown>) => words && `'${words}'`;

/** Nothing to say when all of it is written there as it is. */
function noteFor(...found: Found<unknown>[]): FieldNote | undefined {
  if (found.some((one) => one.value === null)) return byHand(found.map(quoted));
  const worked = [...new Set(found.filter((one) => one.state === "afgeleid").map(quoted))];
  return worked.length > 0 ? { text: `Afgeleid uit ${worked.join(" en ")}. Klopt dit?`, look: true } : undefined;
}
/** The client has one of these too, so a message that is silent about it misses nothing. */
const noteUnlessUsual = (found: Found<string>) => (found.words === null ? undefined : noteFor(found));

/** A day and a time stand in one field. Half of it cannot, so the line says which half there is. */
function noteForMoment(filled: boolean, day: Found<string>, time: Found<string>): FieldNote | undefined {
  if (filled) return noteFor(day, time);
  const inFull = day.value && formatDutchDay(day.value, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return byHand([inFull || quoted(day), time.value ?? quoted(time)]);
}

export function fromMessage(read: ShiftRead, usual: ClientDefaults | null): FromMessage {
  const { date, start, end, role, headcount, city, address, dressCode } = read;
  // A time that the clock skips that night is no time.
  const at = (day: string, time: string) => (skippedTimeMessage(day, time) ? null : parseDutchDateTime(day, time));
  const startsAt = date.value && start.value ? at(date.value, start.value) : null;
  // Without a start nobody knows whether "tot 01:00" is that day or the next.
  const endsAt =
    startsAt && end.value ? at(endsNextDay(start.value!, end.value) ? addDaysToKey(date.value!, 1) : date.value!, end.value) : null;

  const said: Partial<ShiftFields> = {
    ...(startsAt && { startsAt }),
    ...(endsAt && { endsAt }),
    ...(role.value && { roleNeeded: role.value }),
    // There with nothing in it: then the field on the form stays empty.
    headcount: headcount.value ?? undefined,
    ...(address.value && { location: address.value }),
    ...(city.value && { city: city.value }),
    ...(dressCode.value && { dressCode: dressCode.value }),
  };
  return {
    said,
    fields: { ...(usual && { dressCode: usual.dressCode }), ...said, ...(usual && placeOfShift(said, usual)) },
    notes: {
      startsAt: noteForMoment(startsAt !== null, date, start),
      endsAt: noteForMoment(endsAt !== null, date, end),
      roleNeeded: noteFor(role),
      headcount: noteFor(headcount),
      city: noteUnlessUsual(city),
      location: noteUnlessUsual(address),
      dressCode: noteUnlessUsual(dressCode),
    },
    day: date.value && formatDutchDay(date.value, { weekday: "long", day: "numeric", month: "long" }),
  };
}
