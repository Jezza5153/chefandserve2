/**
 * Sample data for email template previews.
 *
 * Kept in a separate file so the gallery page can show the raw JSON
 * inside a <details> at the bottom — easy debugging when something looks off.
 *
 * Keep this data realistic but obviously fake (no real chef/client names).
 */

import { invoiceTotals } from "@/lib/invoice-totals";
import { invoiceView, surchargeText, type LineToShow } from "@/lib/invoice-view";
import { LENDING_NOTICE } from "@/lib/lending-notice";
import { rateText, TERMS } from "@/lib/terms";

export type TemplateKey =
  | "magic-link"
  | "shift-proposed"
  | "shift-confirmed-client"
  | "shift-confirmed-client-proposal"
  | "portal-invite"
  | "document-refused"
  | "hours-corrected"
  | "invoice";

const APP = process.env.NEXT_PUBLIC_APP_URL ?? "https://app.chefandserve.nl";

const confirmedClient = {
  clientContactName: "Eva van der Berg",
  companyName: "Restaurant De Voorbeeld",
  chefName: "Sander Bakker",
  chefVakniveau: "Sous-chef",
  chefYears: 8,
  shiftWhen: "Vrijdag 14 juni 2026, 17:00–23:00",
  shiftLocation: "Voorbeeldstraat 12, Amsterdam",
  shiftRole: "Sous-chef",
};

const shiftDate = new Date("2026-06-14");
const line = { shiftDate: null, workedMinutes: null, rateCents: null, vatRateBps: 2100, vatNote: null };
const invoiceLines: LineToShow[] = [
  { ...line, id: "1", kind: "hours", description: "Sander Bakker — Sous-chef op 14 juni 2026", shiftDate, workedMinutes: 450, rateCents: 4500, amountCents: 33_750 },
  { ...line, id: "2", kind: "surcharge", description: surchargeText({ label: "Nachttoeslag", clientPctBps: 5000 }, "Sander Bakker", "14 juni"), shiftDate, workedMinutes: 113, rateCents: 4500, amountCents: 4_238 },
  { ...line, id: "3", kind: "expense", description: "Parkeren (Sander Bakker)", amountCents: 1_250 },
];

const fromSix = { startedAt: new Date("2026-06-14T16:00:00Z"), breakMinutes: 30 };

export const sampleProps = {
  "magic-link": {
    url: `${APP}/api/auth/callback/email?token=preview-token-not-valid`,
    recipientEmail: "voorbeeld@chefandserve.nl",
    host: "Chef & Serve",
  },
  "shift-proposed": {
    chefName: "Sander Bakker",
    clientName: "Restaurant De Voorbeeld",
    shiftWhen: "Vrijdag 14 juni 2026, 17:00–23:00",
    shiftRole: "souschef",
    shiftCity: "Amsterdam",
    shiftRateEur: 32.5,
    shiftNotes:
      "Drukke avond, brigade van 4. Sander past goed bij hun keuken — Italiaans + grill.",
    placementUrl: `${APP}/chef/shifts/preview-placement-id`,
  },
  "shift-confirmed-client": confirmedClient,
  // The same mail with the texts a lawyer still has to approve. No client gets it while
  // CLIENT_TERMS_ENABLED and WAADI_NOTICE_ENABLED are off.
  "shift-confirmed-client-proposal": {
    ...confirmedClient,
    rateText: rateText(4500),
    termsVersion: TERMS.version,
    termsUrl: `${APP}${TERMS.path}`,
    lendingNotice: LENDING_NOTICE,
  },
  "portal-invite": {
    recipientName: "Sander Bakker",
    recipientKind: "chef" as const,
    loginUrl: `${APP}/login`,
  },
  "document-refused": {
    chefName: "Sander Bakker",
    kind: "Certificaat",
    reason: "Niet goed leesbaar. De onderste regel staat er niet op.",
    pageUrl: `${APP}/chef/documenten`,
  },
  "hours-corrected": {
    reader: "chef" as const,
    recipientName: "Sander Bakker",
    otherName: "Restaurant De Voorbeeld",
    shiftDay: "zondag 14 juni 2026",
    was: { ...fromSix, endedAt: new Date("2026-06-14T21:30:00Z"), workedMinutes: 300, amountCents: 16_250 },
    now: { ...fromSix, endedAt: new Date("2026-06-14T22:30:00Z"), workedMinutes: 360, amountCents: 19_500 },
    pageUrl: `${APP}/chef/hours/preview-placement-id`,
  },
  invoice: {
    view: invoiceView(
      {
        ...invoiceTotals(invoiceLines),
        number: "2026-0012",
        status: "sent",
        issuedAt: new Date("2026-07-01T09:00:00Z"),
        creditsInvoiceId: null,
        clientReference: "PO-4711",
        billToName: "Restaurant De Voorbeeld",
        billToAddress: "Voorbeeldstraat 12, 1000 AA Amsterdam",
        billToKvk: "00000000",
        billToBtw: null,
        seller: {
          legalName: "Voorbeeld Koks B.V.",
          street: "Voorbeeldkade 1",
          postcode: "1000 AA",
          city: "Amsterdam",
          kvk: "00000000",
          btw: "NL000000000B00",
          iban: "NL00VOOR0000000000",
          accountName: "Voorbeeld Koks",
        },
        periodStart: new Date("2026-06-01"),
        periodEnd: new Date("2026-06-30"),
        issueDate: new Date("2026-07-01"),
        dueDate: new Date("2026-07-15"),
      },
      invoiceLines,
    ),
    invoiceUrl: `${APP}/client/invoices/preview-invoice-id`,
  },
} as const;
