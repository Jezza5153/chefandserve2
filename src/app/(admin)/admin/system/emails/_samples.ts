/**
 * Sample data for email template previews.
 *
 * Kept in a separate file so the gallery page can show the raw JSON
 * inside a <details> at the bottom — easy debugging when something looks off.
 *
 * Keep this data realistic but obviously fake (no real chef/client names).
 */

import { LENDING_NOTICE } from "@/lib/lending-notice";
import { rateText, TERMS } from "@/lib/terms";

export type TemplateKey =
  | "magic-link"
  | "shift-proposed"
  | "shift-confirmed-client"
  | "shift-confirmed-client-proposal"
  | "portal-invite";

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
} as const;
