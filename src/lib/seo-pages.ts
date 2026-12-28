/**
 * Every public page a search engine should find, with the day its content last changed.
 *
 * Change the date when a reader would notice the difference: text, prices, questions, links.
 * A date that moves with every release tells a search engine nothing, so never compute it.
 * Not here: /privacy-chef and /privacy-klant, which are still drafts.
 */
export const publicPages = {
  "/": "2026-12-22",

  "/chef-inhuren-hotel-amsterdam": "2026-12-22",
  "/payroll-chef-inhuren": "2026-12-22",

  "/horeca-personeel-inhuren": "2026-12-22",
  "/chef-inhuren": "2026-12-22",
  "/kok-inhuren-amsterdam": "2026-12-22",
  "/hotel-personeel-inhuren": "2026-12-22",
  "/horeca-uitzendbureau-amsterdam": "2026-12-22",
  "/bediening-inhuren": "2026-12-22",
  "/tijdelijk-horeca-personeel": "2026-12-22",
  "/premium-kok-inhuren-hotel-restaurant": "2026-12-22",
  "/horeca-freelancer": "2026-12-22",
  "/catering-personeel-inhuren": "2026-12-22",
  "/evenement-personeel-inhuren": "2026-12-22",
  "/hospitality-recruitment": "2026-12-22",
  "/keuken-personeel-inhuren": "2026-12-22",
  "/restaurant-personeel-inhuren": "2026-12-22",
  "/horeca-personeel-den-haag": "2026-12-22",
  "/horeca-personeel-rotterdam": "2026-12-22",
  "/werken-als-chef-kok-tophotels-restaurants": "2026-12-22",

  "/horeca-personeel-aanvragen": "2026-12-22",
  "/sollicitatie": "2026-12-22",
  "/aanmelden": "2026-12-22",

  "/our-offer": "2026-12-22",
  "/who-we-are": "2026-12-22",
  "/work-with-us": "2026-12-22",
  "/contact-us": "2026-12-22",
  "/over-chef-and-serve-horeca-uitzendbureau-amsterdam": "2026-12-22",
  "/over-maarten": "2026-12-22",
  "/ik-ben-maarten-chef-and-serve": "2026-12-22",

  "/privacybeleid": "2026-12-22",
  "/algemene-voorwaarden": "2026-12-22",
} as const;
