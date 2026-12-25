# Chef & Serve — v2.0

Premium horeca uitzendbureau Amsterdam. Marketing site + operations platform on Next.js 15, TypeScript, Tailwind, Neon Postgres, Auth.js.

> **For contributors / devs:** start with [`BUILD_PLAN.md`](./BUILD_PLAN.md) — environments, URLs, tokens, the 6 Phase 0 PRs in detail.
>
> **Strategic 12-week roadmap:** [`ROADMAP.md`](./ROADMAP.md)
>
> **The AI layer:** [`AI.md`](./AI.md) — how the assistant actually works: agent loop, tools, confirm gate, search in notes, proactive jobs, known gaps.

**Staging:** https://chefandserve2.vercel.app
**Production (post-launch):** https://chefandserve.nl (marketing) + https://app.chefandserve.nl (admin/portal)

## Stack

- **Next.js 15** (App Router, React Server Components)
- **React 19**
- **TypeScript 5.6** (strict)
- **Tailwind CSS 3.4** with custom design tokens (burgundy/ink palette, Prata serif + Roboto + Poppins)
- **next/image** for automatic WebP/AVIF (no more ShortPixel)
- **next/font** for self-hosted Google Fonts
- JSON-LD: `lib/jsonld.ts` for the facts about the company, the founder and the services (EmploymentAgency+LocalBusiness), `lib/schema.ts` for the page, breadcrumb and FAQ parts
- Native App Router `robots.ts` and `sitemap.ts`
- Vercel-native deployment

## Local dev

```bash
npm install
npm run dev
# open http://localhost:3000
```

## Build

```bash
npm run build
npm run start  # serve the production build locally on :3000
```

## Project structure

```
src/
├── app/
│   ├── layout.tsx                          Root layout (fonts, site-wide JSON-LD)
│   ├── page.tsx                            Homepage
│   ├── globals.css                         Tailwind + .prose-cs typography
│   ├── robots.ts                           robots.txt generator
│   ├── sitemap.ts                          sitemap.xml generator
│   ├── chef-inhuren-hotel-amsterdam/       Pillar 1 — Hotel
│   ├── payroll-chef-inhuren/               Pillar 2 — Payroll
│   ├── horeca-personeel-inhuren/           Main service page
│   ├── {other service pages}/              Built with the ServicePage component
│   ├── our-offer/                          Services overview
│   ├── who-we-are/                         About company
│   ├── work-with-us/                       Careers
│   ├── contact-us/                         Contact + form
│   ├── over-maarten/                       Founder bio
│   ├── ik-ben-maarten-chef-and-serve/      Founder voice (legacy URL)
│   ├── over-chef-and-serve-…/              Legacy URL preserved
│   ├── privacybeleid/                      AVG privacy policy
│   └── algemene-voorwaarden/               Terms of service
├── components/
│   ├── Header.tsx
│   ├── MobileMenu.tsx                      The menu on a phone or tablet
│   ├── Footer.tsx
│   ├── TrustBanner.tsx                     Burgundy compliance banner
│   ├── FAQAccordion.tsx                    Server component with real <details>
│   ├── ComparisonTable.tsx                 Payroll vs ZZP vs Uitzendbureau vs Vast
│   ├── InlineLink.tsx                      A link inside running text
│   ├── LegalSource.tsx                     Link to an official source, and the day it was last read
│   ├── ClosingCTA.tsx                      The block that ends a page: form, mail, phone
│   ├── JsonLd.tsx                          Renders @graph JSON-LD blocks
│   └── ServicePage.tsx                     Reusable template for service pages
├── lib/
│   ├── site.ts                             Business facts (single source of truth)
│   ├── jsonld.ts                           JSON-LD about the company, founder, website and services
│   ├── schema.ts                           Other JSON-LD builders (page, breadcrumb, FAQ, graph)
│   ├── seo-pages.ts                        Every page for the sitemap, with its last-changed date
│   ├── seo-redirects.ts                    Old and short addresses, and where they lead
│   ├── legal-sources.ts                    The pages behind the explanations of the law
│   └── faqs.ts                             Questions of the hotel guide and the payroll guide
└── public/
    └── images/                             Brand media (logo, hero, etc.)
```

## Environment variables

Copy `.env.example` to `.env.local` and fill it in. `src/lib/env.ts` checks the settings: without the required ones the app does not start. These two are for the public site:

```bash
# Production URL — used in metadata + sitemap + schema
NEXT_PUBLIC_SITE_URL=https://chefandserve.nl

# Google Search Console verification token (optional)
GOOGLE_SITE_VERIFICATION=your-token-here
```

Set the same variables in Vercel project settings.

Mail only reaches people in production. On your own computer and on a test site every mail goes to the address in `MAIL_REDIRECT_TO`; without that setting no mail leaves, also not the link to log in. How to make a test site: [`docs/ops/staging.md`](./docs/ops/staging.md).

## Deploy to Vercel

1. Push the repo to GitHub (or any Git provider Vercel supports).
2. Import the project in Vercel → it auto-detects Next.js.
3. Add env vars in Vercel project settings.
4. Hit deploy. First build takes ~1–2 minutes.

### Connecting the chefandserve.nl domain

1. In Vercel: project → Settings → Domains → add `chefandserve.nl` and `www.chefandserve.nl`.
2. Update DNS at your registrar to point to Vercel (Vercel shows the exact records).
3. Vercel auto-issues a Let's Encrypt SSL cert.

## Editing content

All business facts are in **`src/lib/site.ts`**. Change once, ripples through:
- JSON-LD schema (organization, services, contact)
- Footer (address, phone, email)
- All pricing tables on service pages
- The phone number and mail address under every mail (the mails of the workers have their own copy in `workers/_lib.ts`)

Who at the office gets the mail about a form is not in the code: set it on `/admin/system/notifications`. What stands on an invoice as our own company (name, KvK, btw number, account) is not in the code either: fill it in on `/admin/business/bedrijfsgegevens`.

The questions of the hotel guide (`/chef-inhuren-hotel-amsterdam`) and the payroll guide (`/payroll-chef-inhuren`) are in **`src/lib/faqs.ts`**. Every other page keeps its questions next to its own text. A question stands on one page only (a test fails otherwise).

Where a page explains the law, it links to the source and says on which day that was last read. Most sources are in **`src/lib/legal-sources.ts`**; some pages hold a link of their own. The date does not move by itself: after reading the sources again, change it on the page and in `src/lib/seo-pages.ts`.

Service pages share the `<ServicePage>` template in `src/components/ServicePage.tsx` — to add a new service, copy `src/app/horeca-personeel-inhuren/page.tsx`, adjust the slug + content, and add the page to `src/lib/seo-pages.ts` (a test fails when you forget).

## Images

Drop image files into `public/images/`. Reference them as `/images/filename.ext` in `<Image>` components or `<img>` tags.

Required images:
- `public/images/logo.png` — 1563×1563 (used in JSON-LD)
- `public/images/hero-video.mp4` and `hero-poster.jpg` — the video at the top of the homepage, and the still shown before it plays

Next.js will automatically generate WebP/AVIF variants on first request.

## SEO / GEO compliance

- ✅ Yoast-equivalent JSON-LD on every page (organization, person, website, webpage, breadcrumb, FAQ, service)
- ✅ Explanations of the law link to a source and say when it was last read
- ✅ AI bot allowlist in `robots.ts` (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, etc.)
- ✅ Sitemap with a fixed last-changed date per page
- ✅ Only the real address (chefandserve.nl) may be listed by search engines
- ✅ Metadata API (title template, OG, Twitter, robots)
- ✅ Canonical URLs on every page

## License

Proprietary. © Chef &amp; Serve {new Date().getFullYear()}.
