/**
 * Structured data about a page: what it is, where it stands, its questions, its article.
 * The company, the founder, the site and the services are in `./jsonld`.
 */
import { site } from "./site";

type Schema = Record<string, unknown>;

export function webpageNode(opts: {
  url: string;
  name: string;
  description: string;
  dateModified?: string;
}): Schema {
  return {
    "@type": "WebPage",
    "@id": opts.url,
    url: opts.url,
    name: opts.name,
    description: opts.description,
    isPartOf: { "@id": `${site.url}/#website` },
    about: { "@id": `${site.url}/#organization` },
    inLanguage: site.locale,
    ...(opts.dateModified ? { dateModified: opts.dateModified } : {}),
  };
}

export function breadcrumbNode(items: Array<{ name: string; url: string }>): Schema {
  return {
    "@type": "BreadcrumbList",
    "@id": `${items[items.length - 1].url}#breadcrumb`,
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function faqPageNode(opts: { url: string; faqs: Array<{ q: string; a: string }> }): Schema {
  return {
    "@type": "FAQPage",
    "@id": `${opts.url}#faqpage`,
    inLanguage: site.locale,
    mainEntity: opts.faqs.map(({ q, a }) => ({
      "@type": "Question",
      name: q,
      acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
}

export function articleNode(opts: {
  url: string;
  headline: string;
  description: string;
  datePublished: string;
  dateModified: string;
  image?: string;
  /** Only a text that the founder wrote himself names him; every other one names the company. */
  byFounder?: boolean;
}): Schema {
  return {
    "@type": "Article",
    "@id": `${opts.url}#article`,
    headline: opts.headline,
    description: opts.description,
    datePublished: opts.datePublished,
    dateModified: opts.dateModified,
    author: { "@id": `${site.url}/#${opts.byFounder ? "maarten-hogeveen" : "organization"}` },
    publisher: { "@id": `${site.url}/#organization` },
    mainEntityOfPage: { "@id": opts.url },
    inLanguage: site.locale,
    ...(opts.image
      ? {
          image: {
            "@type": "ImageObject",
            url: opts.image,
          },
        }
      : {}),
  };
}

export function buildGraph(...nodes: Schema[]): string {
  const graph: Schema = {
    "@context": "https://schema.org",
    "@graph": nodes,
  };
  return JSON.stringify(graph);
}
