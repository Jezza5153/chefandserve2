import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero, SectionLabel } from "@/components/PageHero";
import { TrustBanner } from "@/components/TrustBanner";
import type { FAQ } from "@/lib/faqs";
import {
  articleNode,
  breadcrumbNode,
  buildGraph,
  faqPageNode,
  webpageNode,
} from "@/lib/schema";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

const SLUG = "over-chef-and-serve-horeca-uitzendbureau-amsterdam";
const TITLE = "Van JUSTHORECA naar een nieuw uitzendbureau";
const DESCRIPTION =
  "Hoe Chef & Serve in 2025 ontstond: van de keuken naar JUSTHORECA, waarom dat stopte en wat er daarna begon. Met de bedrijfsgegevens erbij.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const history = [
  {
    when: "Eerst",
    title: "De keuken",
    body: (
      <>
        Oprichter Maarten Hogeveen was kok in keukens in en rond Amsterdam. Lees{" "}
        <Link href="/over-maarten" className="text-burgundy underline underline-offset-4">
          in welke keukens hij werkte
        </Link>
        .
      </>
    ),
  },
  {
    when: "2017",
    title: "JUSTHORECA begint",
    body: "Keukens zochten koks, en veel koks wilden liever op verschillende plekken werken dan in één vast huis. JUSTHORECA bracht ze bij elkaar, vooral met koks die als zelfstandige werkten.",
  },
  {
    when: "2025",
    title: "De controle komt terug",
    body: (
      <>
        Sinds 1 januari 2025 controleert de Belastingdienst weer gewoon of een zelfstandige
        eigenlijk een werknemer is. Juist in een keuken is dat een lastig punt: een kok draait
        mee in uw rooster en krijgt aanwijzingen van uw chef, net als uw eigen mensen. Voor
        Maarten was dat de reden om met JUSTHORECA te stoppen.
      </>
    ),
  },
  {
    when: "2025",
    title: "Chef & Serve begint",
    body: "Een nieuw bedrijf met een eigen inschrijving bij de Kamer van Koophandel. Het werk is hetzelfde: koks en bediening vinden voor hotels, restaurants, cateraars en evenementen.",
  },
];

const legal = [
  `Geregistreerd bij Kamer van Koophandel onder nummer ${site.kvk}`,
  `Gevestigd op ${site.address.street}, ${site.address.postalCode} ${site.address.locality}`,
  "100% loondienst-model — geen ZZP-tussenkomst",
  "Compliant met de Wet DBA",
];

const FAQS: FAQ[] = [
  {
    q: "Is Chef & Serve hetzelfde bedrijf als JUSTHORECA?",
    a: "Nee. JUSTHORECA begon in 2017 en stopte in 2025. Chef & Serve begon in 2025 en heeft een eigen nummer in het Handelsregister. Wat ze delen, is Maarten Hogeveen.",
  },
  {
    q: "Werkt Chef & Serve alleen voor grote hotels?",
    a: "Nee. In het aanvraagformulier kiest u zelf wat voor zaak u heeft: een brasserie, fine dining, een hotel, catering, een evenement of een bedrijfsrestaurant. Ook voor één kok op één avond kunt u een aanvraag doen.",
  },
  {
    q: "Welke voorwaarden gelden er als ik personeel inhuur?",
    a: "Onze algemene voorwaarden, die op deze site staan. Daarin leest u over tarieven, afzeggen, uren, ziekte en aansprakelijkheid. Voor uw opdracht krijgt u daarnaast een schriftelijke bevestiging.",
  },
];

export default function Page() {
  const url = `${site.url}/${SLUG}`;
  const pageGraph = buildGraph(
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    articleNode({
      url,
      headline: TITLE,
      description: DESCRIPTION,
      datePublished: "2025-12-01",
      dateModified: publicPages["/over-chef-and-serve-horeca-uitzendbureau-amsterdam"],
    }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Over Chef & Serve", url },
    ]),
    faqPageNode({ url, faqs: FAQS }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Over Chef & Serve"
        title="Hoe Chef & Serve is ontstaan"
        intro={
          <p>
            Chef &amp; Serve bestaat sinds 2025. Oprichter Maarten Hogeveen was eerst kok
            en werkte daarna acht jaar aan een ander uitzendbureau, JUSTHORECA. Dit is hoe
            het een in het ander overging.
          </p>
        }
        image="/images/restaurant-interior.jpg"
        imageAlt="Medewerker maakt een restauranttafel klaar"
      >
        <IntakeButton light />
      </PageHero>

      <section className="bg-white py-12">
        <div className="mx-auto max-w-container px-4">
          <TrustBanner />
        </div>
      </section>

      {/* History */}
      <section className="bg-white pb-20 md:pb-28">
        <div className="mx-auto max-w-3xl px-4">
          <h2 className="font-serif text-3xl text-ink-900 md:text-5xl">Van keuken naar bureau</h2>
          <ol className="mt-12 space-y-12">
            {history.map((h) => (
              <li key={h.title} className="gap-10 md:flex">
                <p className="shrink-0 font-serif text-3xl text-burgundy md:w-28">{h.when}</p>
                <div>
                  <h3 className="mt-2 font-serif text-xl text-ink-900 md:mt-0 md:text-2xl">{h.title}</h3>
                  <p className="mt-3 leading-relaxed text-ink-700">{h.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-12 text-sm text-ink-700">
            Bronnen over de controle:{" "}
            <a
              href="https://www.belastingdienst.nl/wps/wcm/connect/nl/arbeidsrelaties/content/handhaving"
              className="text-burgundy underline underline-offset-4"
            >
              Belastingdienst
            </a>{" "}
            en{" "}
            <a
              href="https://khn.nl/nieuws/zzp-en-schijnzelfstandigheid-waarop-moet-je-als-horecaondernemer-letten"
              className="text-burgundy underline underline-offset-4"
            >
              Koninklijke Horeca Nederland
            </a>
            , gelezen op 22 december 2026.
          </p>
        </div>
      </section>

      {/* Company details */}
      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto max-w-3xl px-4">
          <SectionLabel>Juridische basis</SectionLabel>
          <h2 className="mt-3 font-serif text-3xl text-ink-900 md:text-5xl">De bedrijfsgegevens</h2>
          <ul className="mt-6 space-y-3">
            {legal.map((l) => (
              <li key={l} className="text-ink-700">
                {l}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="bg-white py-12 md:py-20">
        <div className="mx-auto max-w-3xl px-4">
          <FAQAccordion faqs={FAQS} heading="Vragen over het bedrijf" />
        </div>
      </section>

      <ClosingCTA heading="Personeel nodig of vragen?" />
    </>
  );
}
