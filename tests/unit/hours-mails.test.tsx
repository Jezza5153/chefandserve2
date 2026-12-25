/** Every hours mail names the day of the shift, in Dutch, in Dutch time. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { HoursApprovedChefEmail } from "@/emails/HoursApprovedChefEmail";
import { HoursApprovedKlantEmail } from "@/emails/HoursApprovedKlantEmail";
import { HoursRejectedByAdminEmail } from "@/emails/HoursRejectedByAdminEmail";
import { HoursRejectedByKlantChefEmail } from "@/emails/HoursRejectedByKlantChefEmail";
import { HoursReminderChefEmail } from "@/emails/HoursReminderChefEmail";
import { HoursReminderKlantEmail } from "@/emails/HoursReminderKlantEmail";
import { HoursSignedAdminEmail } from "@/emails/HoursSignedAdminEmail";
import { HoursSignedChefEmail } from "@/emails/HoursSignedChefEmail";
import { HoursSubmittedKlantEmail } from "@/emails/HoursSubmittedKlantEmail";

const chef = "Chef Test";
const client = "Hotel Test";
const url = "https://app.test.invalid/x";

const templates: Record<string, (shiftDate: Date | string) => ReactElement> = {
  submitted: (shiftDate) =>
    HoursSubmittedKlantEmail({
      recipientName: client,
      chefName: chef,
      shiftDate,
      scheduledStart: "10:00",
      scheduledEnd: "18:00",
      actualStart: "10:00",
      actualEnd: "18:00",
      breakMinutes: 0,
      workedHoursLabel: "8 uur",
      amountExVatEur: 360,
      signUrl: url,
    }),
  signedChef: (shiftDate) =>
    HoursSignedChefEmail({
      recipientName: chef,
      clientName: client,
      shiftDate,
      workedHoursLabel: "8 uur",
      expectedAmountEur: 224,
    }),
  signedAdmin: (shiftDate) =>
    HoursSignedAdminEmail({
      chefName: chef,
      clientName: client,
      shiftDate,
      workedHoursLabel: "8 uur",
      chefAmountEur: 224,
      clientAmountEur: 360,
      marginEur: 136,
      approveUrl: url,
    }),
  rejectedByClient: (shiftDate) =>
    HoursRejectedByKlantChefEmail({
      recipientName: chef,
      clientName: client,
      shiftDate,
      klantNote: "Pauze klopt niet",
      editUrl: url,
    }),
  rejectedByOfficeChef: (shiftDate) =>
    HoursRejectedByAdminEmail({
      recipientName: chef,
      recipientRole: "chef",
      chefName: chef,
      clientName: client,
      shiftDate,
      adminNote: "Pauze ontbreekt",
      editUrl: url,
    }),
  rejectedByOfficeClient: (shiftDate) =>
    HoursRejectedByAdminEmail({
      recipientName: client,
      recipientRole: "klant",
      chefName: chef,
      clientName: client,
      shiftDate,
      adminNote: "Pauze ontbreekt",
    }),
  approvedChef: (shiftDate) =>
    HoursApprovedChefEmail({
      recipientName: chef,
      clientName: client,
      shiftDate,
      workedHoursLabel: "8 uur",
      expectedAmountEur: 224,
      nextStep: "Je uren gaan mee met de volgende loonrun.",
    }),
  approvedClient: (shiftDate) =>
    HoursApprovedKlantEmail({
      recipientName: client,
      chefName: chef,
      shiftDate,
      workedHoursLabel: "8 uur",
      amountExVatEur: 360,
    }),
  reminderChef: (shiftDate) =>
    HoursReminderChefEmail({ recipientName: chef, clientName: client, shiftDate, stage: "24h", submitUrl: url }),
  reminderClient: (shiftDate) =>
    HoursReminderKlantEmail({ recipientName: client, chefName: chef, shiftDate, signUrl: url }),
};

const DAYS = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
const MONTHS = [
  "januari", "februari", "maart", "april", "mei", "juni",
  "juli", "augustus", "september", "oktober", "november", "december",
];

for (const [name, template] of Object.entries(templates)) {
  test(`${name}: right day for every month and weekday`, () => {
    for (let month = 0; month < 12; month++) {
      for (let day = 8; day < 15; day++) {
        const noon = new Date(Date.UTC(2027, month, day, 12));
        const label = `${DAYS[noon.getUTCDay()]} ${day} ${MONTHS[month]}`;
        for (const shiftDate of [noon, noon.toISOString()]) {
          const html = renderToStaticMarkup(template(shiftDate));
          assert.ok(html.includes(label), `${name} should say "${label}"`);
          assert.doesNotMatch(html, /Invalid Date/);
        }
      }
    }
  });

  test(`${name}: a shift that starts after midnight belongs to the new day`, () => {
    // 00:30 on Friday 2 July in the Netherlands.
    assert.match(renderToStaticMarkup(template(new Date("2027-07-01T22:30:00Z"))), /vrijdag 2 juli/);
  });
}

test("the client reads that the hours will be invoiced, and no day for it: the office agrees on that", () => {
  const html = renderToStaticMarkup(templates.approvedClient!(new Date("2027-07-01T12:00:00Z")));
  assert.match(html, /We factureren de goedgekeurde uren\./);
  assert.doesNotMatch(html, /werkdagen|factuur volgt/);
});

test("the office reads the difference between the two rates as the rate margin", () => {
  const html = renderToStaticMarkup(templates.signedAdmin!(new Date("2027-07-01T12:00:00Z")));
  assert.match(html, /Tariefmarge<\/span>\s*€\s?136,00/);
});

test("the client mails say that the amount is without VAT", () => {
  const noon = new Date("2027-07-01T12:00:00Z");
  for (const mail of [templates.submitted!, templates.approvedClient!]) {
    assert.match(renderToStaticMarkup(mail(noon)), /Bedrag excl\. btw<\/span>\s*€\s?360,00/);
  }
});

test("a surcharge stands on its own row, between the hours and what they come to together", () => {
  const shiftDate = new Date("2027-07-01T12:00:00Z");
  const words = (mail: ReactElement) => renderToStaticMarkup(mail).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const forChef = words(
    HoursApprovedChefEmail({
      recipientName: chef, clientName: client, shiftDate, workedHoursLabel: "8 uur", nextStep: "Klaar.",
      expectedAmountEur: 271.1,
      surcharges: [{ label: "Nachttoeslag", amountEur: 26.37 }, { label: "Zondagtoeslag", amountEur: 20.73 }],
    }),
  );
  assert.match(forChef, /Uren €224,00 Toeslag €26,37 \(Nachttoeslag\) Toeslag €20,73 \(Zondagtoeslag\) Vergoeding €271,10/);
  const forClient = words(
    HoursApprovedKlantEmail({
      recipientName: client, chefName: chef, shiftDate, workedHoursLabel: "8 uur",
      amountExVatEur: 402.38, surcharges: [{ label: "Nachttoeslag", amountEur: 42.38 }],
    }),
  );
  assert.match(forClient, /Bedrag excl\. btw €360,00 Toeslag excl\. btw €42,38 \(Nachttoeslag\) Samen excl\. btw €402,38/);

  for (const mail of [templates.approvedChef!, templates.approvedClient!]) assert.doesNotMatch(words(mail(shiftDate)), /[Tt]oeslag|Samen/);
});
