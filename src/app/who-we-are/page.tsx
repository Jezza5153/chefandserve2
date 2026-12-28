import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero, SectionLabel } from "@/components/PageHero";
import { SplitSection } from "@/components/SplitSection";
import type { FAQ } from "@/lib/faqs";
import {
  breadcrumbNode,
  buildGraph,
  faqPageNode,
  webpageNode,
} from "@/lib/schema";
import { site } from "@/lib/site";

const SLUG = "who-we-are";
const TITLE = "Over ons: wie er met uw aanvraag bezig is";
const DESCRIPTION =
  "Wie leest uw aanvraag, wie kiest de kok en wie geeft hem leiding? Zo verdelen Chef & Serve, uw zaak en de medewerker het werk rond een dienst.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

/** Our own general terms, articles 3, 4, 7, 8 and 9, and what the two portals ask. */
const roles = [
  {
    who: "Wij",
    title: "Vóór de dienst",
    tasks: [
      "Lezen uw aanvraag en vragen door als er iets ontbreekt",
      "Vragen de medewerker om een geldig identiteitsbewijs, persoonlijke gegevens en eerdere werkplekken",
      "Kiezen wie wij voorstellen en leggen de afspraak schriftelijk vast",
      "Zoeken iemand anders als de medewerker ziek wordt",
    ],
  },
  {
    who: "U",
    title: "Tijdens de dienst",
    tasks: [
      "Geeft de leiding: wat er gebeurt, in welke volgorde en op welke manier",
      "Zorgt voor een veilige werkplek en legt uit waar iemand op moet letten",
      "Vertelt vooraf wat iemand moet weten: ingang, kleding, aanspreekpunt",
      "Controleert na afloop de uren. Maakt u binnen vijf werkdagen geen bezwaar, dan gelden ze als goedgekeurd",
    ],
  },
  {
    who: "De medewerker",
    title: "Van ja tot uren",
    tasks: [
      "Leest vooraf waar, wanneer en wat, en zegt dan zelf ja of nee",
      "Werkt volgens uw recepten en uw huisregels",
      "Vult na de dienst begin, einde en pauze in",
    ],
  },
];

const values = [
  {
    label: "Loondienst",
    title: "100% in loondienst",
    body:
      "Wij zijn juridisch werkgever van iedereen die wij plaatsen. Of iemand wel echt als zelfstandige werkt, is daardoor geen vraag voor u.",
  },
  {
    label: "Netwerk",
    title: "Premium netwerk",
    body: `${site.network.chefs}+ gescreende koks en hospitality-pros in actief netwerk.`,
  },
  {
    label: "Snelheid",
    title: "24 uur levertijd",
    body:
      "Bevestiging binnen 4-24 uur, afhankelijk van urgentie. Bij ziekte of uitval zoeken wij direct een vervanger.",
  },
];

const FAQS: FAQ[] = [
  {
    q: "Met wie heb ik contact bij Chef & Serve?",
    a: "Met Maarten of Gina. Zij lezen de aanvragen en kiezen wie ze voorstellen. Bent u nieuw, dan voert Maarten het eerste gesprek.",
  },
  {
    q: "Wat zie ik van de kok voordat hij komt?",
    a: "De naam, het niveau, het aantal jaren ervaring en waarom wij aan deze kok denken. Soms staat er een foto bij. Heeft u er iets op aan te merken, dan laat u dat weten voordat de dienst vaststaat.",
  },
  {
    q: "Moet ik zelf het identiteitsbewijs controleren?",
    a: "Ja, dat is wettelijk verplicht, ook bij een uitzendkracht. Bekijk het originele paspoort of de identiteitskaart voordat iemand begint en neem de gegevens over in uw administratie. Een rijbewijs is hiervoor niet genoeg.",
  },
  {
    q: "Wie is verantwoordelijk als er in de keuken iets misgaat?",
    a: "Tijdens de dienst werkt de medewerker onder uw leiding en toezicht, en u zorgt voor een veilige werkplek. Gaat er iets mis, bel ons dan dezelfde dag. Wat er bij schade geldt, staat in artikel 10 van onze algemene voorwaarden.",
  },
];

export default function Page() {
  const url = `${site.url}/${SLUG}`;
  const pageGraph = buildGraph(
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Wie zijn wij", url },
    ]),
    faqPageNode({ url, faqs: FAQS }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Over Chef & Serve"
        title="Wie zijn wij, en wie doet wat?"
        intro={
          <p>
            Chef &amp; Serve is een uitzendbureau voor de horeca in Amsterdam. Uw
            aanvraag komt bij Maarten of Gina terecht. Hieronder leest u wat zij
            doen, wat u zelf doet en wat u van de medewerker mag verwachten.
          </p>
        }
        image="/images/about-split.jpg"
        imageAlt="Kok snijdt vlees aan het werkblad"
      >
        <IntakeButton light />
      </PageHero>

      {/* Who does what */}
      <section className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <h2 className="max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
            Eén dienst, drie partijen
          </h2>
          <div className="mt-12 grid gap-12 md:grid-cols-3 md:gap-10">
            {roles.map((r) => (
              <div key={r.who}>
                <SectionLabel>{r.title}</SectionLabel>
                <h3 className="mt-3 font-serif text-2xl text-ink-900 md:text-3xl">{r.who}</h3>
                <ul className="mt-4 list-disc space-y-3 pl-5 text-ink-700 marker:text-burgundy">
                  {r.tasks.map((task) => (
                    <li key={task}>{task}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <SplitSection
        bg="gray"
        eyebrow="Hoe wij kiezen"
        title="De computer zet op een rij, een mens beslist"
        body={
          <>
            <p>
              Ons planprogramma laat zien wie er die dag kan. Het kijkt naar het
              niveau dat u vraagt, naar ervaring in hetzelfde soort zaak en naar
              de afstand.
            </p>
            <p>
              Daarna kiest Maarten of Gina. Zij lezen uw toelichting. Schrijft u
              dat de kok alleen staat en dat de kaart Frans is, dan zoeken zij
              iemand die dat aankan.
            </p>
            <p>
              De kok beslist ook mee. Hij krijgt een voorstel en mag nee zeggen.
              Wie bij u binnenkomt, heeft dus zelf voor uw dienst gekozen.
            </p>
          </>
        }
        image="/images/contact-cover.jpg"
        imageAlt="Twee koks lachen samen aan het werkblad"
      />

      {/* Values grid */}
      <section className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-16 text-center">
            <SectionLabel>Waar wij voor staan</SectionLabel>
            <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
              Drie dingen waar wij niet op inleveren
            </h2>
          </div>

          <div className="grid gap-12 md:grid-cols-3 md:gap-10">
            {values.map((v) => (
              <div key={v.label}>
                <SectionLabel>{v.label}</SectionLabel>
                <h3 className="mt-3 font-serif text-2xl text-ink-900 md:text-3xl">
                  {v.title}
                </h3>
                <p className="mt-4 leading-relaxed text-ink-700">{v.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto max-w-3xl px-4">
          <FAQAccordion faqs={FAQS} heading="Vragen over de samenwerking" />
          <p className="text-sm text-ink-700">
            De regels over het identiteitsbewijs komen van{" "}
            <a
              href="https://ondernemersplein.overheid.nl/wetten-en-regels/identiteitsbewijs-controleren-en-bewaren/"
              className="text-burgundy underline underline-offset-4"
            >
              Ondernemersplein
            </a>
            , gelezen op 22 december 2026.
          </p>
          <p className="mt-8 text-ink-700">
            Lees ook{" "}
            <Link
              href="/over-chef-and-serve-horeca-uitzendbureau-amsterdam"
              className="text-burgundy underline underline-offset-4"
            >
              hoe het bedrijf is ontstaan
            </Link>{" "}
            en{" "}
            <Link href="/over-maarten" className="text-burgundy underline underline-offset-4">
              wie Maarten is
            </Link>
            .
          </p>
        </div>
      </section>

      <ClosingCTA
        heading="Eerst kennismaken?"
        body="Vertel in het formulier wat voor zaak u heeft en wat u zoekt. Bent u nieuw bij ons, dan voert Maarten het eerste gesprek."
      />
    </>
  );
}
