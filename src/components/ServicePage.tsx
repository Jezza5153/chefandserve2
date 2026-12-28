import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero, SectionLabel } from "@/components/PageHero";
import { PricingTiles, type ServiceOffer as PricingOffer } from "@/components/PricingTiles";
import { TrustBanner } from "@/components/TrustBanner";
import type { FAQ } from "@/lib/faqs";
import { serviceNode } from "@/lib/jsonld";
import { breadcrumbNode, buildGraph, faqPageNode, webpageNode } from "@/lib/schema";
import { site } from "@/lib/site";

export type ServiceOffer = PricingOffer;

export type ServicePageData = {
  slug: string; // Address without slashes
  title: string; // Full h1
  description: string; // Meta description + intro paragraph (lead)
  intro: React.ReactNode; // Lead paragraph (HTML — can include <strong>)
  breadcrumbLabel: string;
  body: React.ReactNode; // Main page body (h2/h3/p/ul/ol/table)
  faqs?: FAQ[];
  faqHeading?: string;
  /** Price tiles. "vanaf" and "excl. btw" are added; without a price the tile shows the name only */
  offers?: ServiceOffer[];
  /** Own words above the request form at the end; the standard text says how fast we answer */
  cta?: {
    heading?: string;
    body?: string;
  };
  /** Optional hero image override (defaults to service-werving.jpg) */
  heroImage?: string;
  /** Optional eyebrow (defaults to a contextual label derived from breadcrumbLabel) */
  heroEyebrow?: string;
};

/**
 * A page about one service or city, for clients. The button to the request form comes by itself,
 * in the hero and at the end, just like the structured data.
 */
export function ServicePage({ data }: { data: ServicePageData }) {
  const url = `${site.url}/${data.slug}`;
  const heroImage = data.heroImage ?? "/images/service-werving.jpg";
  const heroEyebrow = data.heroEyebrow ?? "Premium hospitality staffing";

  const nodes = [
    webpageNode({ url, name: data.title, description: data.description }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: data.breadcrumbLabel, url },
    ]),
    serviceNode({
      url,
      name: data.title,
      type: data.breadcrumbLabel,
      description: data.description,
      offers: data.offers,
    }),
  ];
  if (data.faqs && data.faqs.length > 0) {
    nodes.push(faqPageNode({ url, faqs: data.faqs }));
  }
  const pageGraph = buildGraph(...nodes);

  return (
    <>
      <JsonLd data={pageGraph} />

      {/* Cinematic page hero */}
      <PageHero
        eyebrow={heroEyebrow}
        title={data.title}
        intro={<p>{data.description}</p>}
        image={heroImage}
        imageAlt={data.breadcrumbLabel}
        size="compact"
      >
        <IntakeButton light />
      </PageHero>

      {/* Body content */}
      <section className="bg-white py-20 md:py-24">
        <div className="mx-auto max-w-container px-4">
          <TrustBanner />

          <div className="mx-auto mt-12 max-w-3xl">
            <div className="prose-cs">{data.intro}</div>
            <div className="prose-cs mt-8">{data.body}</div>
          </div>
        </div>
      </section>

      {/* Pricing tiles (when offers provided) */}
      {data.offers && data.offers.length > 0 && (
        <PricingTiles offers={data.offers} />
      )}

      {/* FAQ */}
      {data.faqs && data.faqs.length > 0 && (
        <section className="bg-bg-gray py-20 md:py-28">
          <div className="mx-auto max-w-container px-4">
            <div className="mb-12 text-center">
              <SectionLabel>Veelgestelde vragen</SectionLabel>
              <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
                {data.faqHeading ?? "Veelgestelde vragen"}
              </h2>
            </div>
            <div className="mx-auto max-w-3xl">
              <FAQAccordion faqs={data.faqs} heading="" />
            </div>
          </div>
        </section>
      )}

      {/* Closing CTA */}
      <ClosingCTA
        heading={data.cta?.heading ?? "Klaar om in te huren?"}
        body={data.cta?.body}
      />
    </>
  );
}
