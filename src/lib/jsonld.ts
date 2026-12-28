/**
 * Structured data about the company, its founder and its services.
 *
 * A search engine repeats what stands here as fact, so every fact comes from `site.ts`.
 * Left out until the owner has confirmed them: opening hours, coordinates, the number of
 * staff, the description of the company and a personal profile of the founder. Never add
 * ratings: there are none on the site.
 *
 * The layout puts the company, the founder and the website on every page. A page points to them
 * by `@id` and never adds them again.
 */
import { navigation, site } from "./site";

type Node = Record<string, unknown>;

const ORGANIZATION = { "@id": `${site.url}/#organization` };
const FOUNDER = { "@id": `${site.url}/#maarten-hogeveen` };

const areaServed = site.areaServed.map((name) => ({ "@type": "City", name }));

export function organizationNode(): Node {
  return {
    "@type": ["EmploymentAgency", "LocalBusiness"],
    ...ORGANIZATION,
    name: site.name,
    alternateName: site.alternateName,
    legalName: site.legalName,
    url: site.url,
    logo: {
      "@type": "ImageObject",
      url: `${site.url}/images/logo.png`,
      width: 1563,
      height: 1563,
    },
    image: `${site.url}/opengraph-image.jpg`,
    sameAs: Object.values(site.social),
    telephone: site.phone,
    email: site.email,
    foundingDate: site.founded,
    founder: FOUNDER,
    address: {
      "@type": "PostalAddress",
      streetAddress: site.address.street,
      postalCode: site.address.postalCode,
      addressLocality: site.address.locality,
      addressRegion: site.address.region,
      addressCountry: site.address.country,
    },
    hasMap: site.mapUrl,
    areaServed,
    contactPoint: {
      "@type": "ContactPoint",
      telephone: site.phone,
      email: site.email,
      contactType: "customer service",
    },
    identifier: { "@type": "PropertyValue", propertyID: "KvK", value: site.kvk },
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: "Diensten",
      itemListElement: navigation.services.map(({ label, href }) => ({
        "@type": "Offer",
        itemOffered: {
          "@type": "Service",
          name: label,
          url: `${site.url}${href}`,
        },
      })),
    },
  };
}

export function founderNode(): Node {
  return {
    "@type": "Person",
    ...FOUNDER,
    name: site.founder.name,
    jobTitle: site.founder.title,
    description: site.founder.bio,
    url: `${site.url}/over-maarten`,
    worksFor: ORGANIZATION,
  };
}

export function websiteNode(): Node {
  return {
    "@type": "WebSite",
    "@id": `${site.url}/#website`,
    url: site.url,
    name: site.name,
    publisher: ORGANIZATION,
    inLanguage: site.locale,
  };
}

export function serviceNode(opts: {
  url: string;
  name: string;
  /** What it is, in a few words: "Bediening inhuren". */
  type: string;
  description: string;
  offers?: Array<{ name: string; pricePerHour?: number }>;
}): Node {
  return {
    "@type": "Service",
    "@id": `${opts.url}#service`,
    serviceType: opts.type,
    name: opts.name,
    description: opts.description,
    url: opts.url,
    provider: ORGANIZATION,
    areaServed,
    ...(opts.offers?.length
      ? {
          offers: opts.offers.map((offer) => ({
            "@type": "Offer",
            name: offer.name,
            // The pages say "vanaf" and "excl. btw": a lowest price, not the price.
            ...(offer.pricePerHour
              ? {
                  priceSpecification: {
                    "@type": "UnitPriceSpecification",
                    minPrice: offer.pricePerHour,
                    priceCurrency: "EUR",
                    valueAddedTaxIncluded: false,
                    unitText: "uur",
                  },
                }
              : {}),
          })),
        }
      : {}),
  };
}
