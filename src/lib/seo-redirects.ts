/**
 * Addresses of the old WordPress site and the page that replaces each one.
 *
 * `next.config.ts` turns them into permanent redirects (308). The first match wins, so a
 * specific address goes above a pattern. No slash at the end: Next matches both forms.
 * A pattern that copies its rest into the new address needs a line for the bare address too:
 * with nothing left to copy, Next's own server answers with an empty address.
 * Left out on purpose, they may be a 404: /global-styles, /e-floating-buttons, /wp-json,
 * /wp-admin and the old photos under /wp-content/uploads.
 */
type OldAddress = { from: string; to: string };

const oldAddresses: OldAddress[] = [
  { from: "/home-nl", to: "/" },
  { from: "/maarten-hogeveen-oprichter-chef-and-serve", to: "/ik-ben-maarten-chef-and-serve" },
  { from: "/horecapersoneel-amsterdam", to: "/horeca-personeel-inhuren" },
  { from: "/tijdelijk-personeel-horeca", to: "/tijdelijk-horeca-personeel" },
  // WordPress completed these short addresses by itself.
  { from: "/contact", to: "/contact-us" },
  { from: "/over", to: "/over-chef-and-serve-horeca-uitzendbureau-amsterdam" },
  { from: "/privacy", to: "/privacybeleid" },
  { from: "/home", to: "/" },
  { from: "/blog/:path*", to: "/" },
  { from: "/author/:path*", to: "/over-maarten" },
  { from: "/category/:path*", to: "/our-offer" },
  { from: "/index.php", to: "/" },
  { from: "/index.php/:path*", to: "/:path*" },

  // Every old page also had a news feed.
  { from: "/feed", to: "/" },
  { from: "/comments/feed", to: "/" },
  { from: "/:slug/feed", to: "/:slug" },
];

export const redirects: OldAddress[] = [
  // The old site served each page a second time under /nl. These come first, so that
  // /nl/home-nl goes straight to the home page and not through /home-nl.
  ...oldAddresses.map(({ from, to }) => ({ from: `/nl${from}`, to })),
  { from: "/nl", to: "/" },
  { from: "/nl/:path*", to: "/:path*" },
  ...oldAddresses,

  { from: "/sitemap_index.xml", to: "/sitemap.xml" },
  { from: "/page-sitemap.xml", to: "/sitemap.xml" },
  { from: "/post-sitemap.xml", to: "/sitemap.xml" },
  { from: "/category-sitemap.xml", to: "/sitemap.xml" },
  { from: "/author-sitemap.xml", to: "/sitemap.xml" },
  { from: "/e-floating-buttons-sitemap.xml", to: "/sitemap.xml" },

  // The logo is used in mail signatures and by partners.
  { from: "/wp-content/uploads/2025/10/CHEF-SERVE_LOGO.png", to: "/images/logo.png" },
  { from: "/wp-content/uploads/2025/10/CHEF-SERVE_LOGO.svg", to: "/images/logo.svg" },
  { from: "/wp-content/uploads/2026/04/logo.png.png", to: "/images/logo.png" },

  // Short address for the request form.
  { from: "/aanvragen", to: "/horeca-personeel-aanvragen" },
];
