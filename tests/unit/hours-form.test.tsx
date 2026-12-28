/** The hours form on the phone of a chef: what it says while he types, wherever the phone is. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { HoursForm } from "@/app/(chef)/chef/hours/[placementId]/HoursForm";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import type { Locale } from "@/lib/i18n/locales";

const ZONES = ["Europe/Amsterdam", "UTC", "America/New_York", "Asia/Tokyo"];
afterEach(() => void (process.env.TZ = "UTC"));

function typing(start: string, end: string, pause = 0, locale: Locale = "nl", chefRateCents = 2800) {
  const html = renderToStaticMarkup(
    <LocaleProvider locale={locale}>
      <HoursForm placementId="p" defaultStart={start} defaultEnd={end} defaultBreakMinutes={pause} defaultNotes="" chefRateCents={chefRateCents} submitAction={() => {}} errorMsg={null} />
    </LocaleProvider>,
  );
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const [button] = html.match(/<button[^>]*type="submit"[^>]*>/)!;
  return { text, canSend: !button.includes('disabled=""') };
}

/** Start, end, pause in minutes, and the length on the screen. */
const shifts: [string, string, number, string][] = [
  ["2027-06-12T10:00", "2027-06-12T18:00", 30, "7 uur 30 min"],
  ["2027-06-12T18:00", "2027-06-13T01:30", 0, "7 uur 30 min"],
  ["2027-12-31T20:00", "2028-01-01T04:00", 15, "7 uur 45 min"],
  ["2027-03-27T22:00", "2027-03-28T06:00", 0, "7 uur"],
  ["2027-10-30T22:00", "2027-10-31T06:00", 0, "9 uur"],
  // The night the clock changes in New York is an ordinary one here.
  ["2027-03-13T22:00", "2027-03-14T06:00", 0, "8 uur"],
];

test("the length is that of the Dutch clock, wherever the phone is", () => {
  for (const zone of ZONES) {
    process.env.TZ = zone;
    for (const [start, end, pause, length] of shifts) {
      const { text, canSend } = typing(start, end, pause);
      assert.ok(text.includes(`Totaal gewerkt ${length} `), `${zone} ${start}: ${text}`);
      assert.ok(canSend);
    }
  }
});

test("a time that the clock skips is named under its own field, in both languages", () => {
  const start = typing("2027-03-28T02:30", "2027-03-28T09:00");
  assert.match(start.text, /begonnen\? 02:30 bestaat niet op 28 maart: om 02:00 gaat de klok een uur vooruit\. Kies een tijd vóór 02:00 of vanaf 03:00\./);
  assert.equal(start.canSend, false);
  const end = typing("2027-03-27T20:00", "2027-03-28T02:15", 0, "en");
  assert.match(end.text, /02:15 does not exist on 28 March: at 02:00 the clock goes forward one hour\. Choose a time before 02:00 or from 03:00\./);
  assert.equal(end.canSend, false);
  assert.doesNotMatch(typing("2027-03-27T20:00", "2027-03-28T03:00").text, /bestaat niet/);
});

test("a pause as long as the shift, or an end before the start, cannot be sent", () => {
  const pause = typing("2027-06-12T10:00", "2027-06-12T10:30", 30);
  assert.match(pause.text, /Pauze is langer dan je totale werktijd/);
  assert.equal(pause.canSend, false);
  // Worked past midnight, but the day of the end is still that of the start.
  const early = typing("2027-06-12T18:00", "2027-06-12T01:00");
  assert.match(early.text, /klaar\? Eindtijd moet later zijn dan starttijd\. .*Kies dan bij het einde de volgende dag\./);
  assert.equal(early.canSend, false);
  assert.match(typing("2027-06-12T18:00", "2027-06-12T01:00", 0, "en").text, /finish\? End time must be later .*choose the next day/);
  // Half filled in is not a mistake yet.
  const half = typing("2027-06-12T18:00", "");
  assert.doesNotMatch(half.text, /Eindtijd moet/);
  assert.equal(half.canSend, false);
});

test("without a rate the form names no amount, and the hours can be sent", () => {
  for (const [locale, sentence] of [["nl", /tarief nog niet bekend/i], ["en", /rate not known yet/i]] as const) {
    const { text, canSend } = typing("2027-06-12T10:00", "2027-06-12T18:00", 0, locale, 0);
    assert.match(text, sentence);
    assert.doesNotMatch(text, /€/);
    assert.ok(canSend);
  }
  assert.match(typing("2027-06-12T10:00", "2027-06-12T18:00").text, /€ ?224,00/);
});
