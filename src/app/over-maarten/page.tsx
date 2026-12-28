import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero } from "@/components/PageHero";
import { SplitSection } from "@/components/SplitSection";
import {
  breadcrumbNode,
  buildGraph,
  webpageNode,
} from "@/lib/schema";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

const SLUG = "over-maarten";
const TITLE = "Maarten Hogeveen: kok en oprichter";
const DESCRIPTION =
  "In welke keukens Maarten Hogeveen werkte, van Restaurant Lute tot Chefstable, wat hij tussen 2017 en 2025 deed en wat hij nu bij Chef & Serve doet.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const kitchens = [
  { name: "Restaurant Lute", what: "Fine dining." },
  { name: "d’Vijff Vlieghen", what: "Nederlandse keuken aan de Spuistraat in Amsterdam." },
  { name: "d’Swarte Walvis", what: "Een klassiek restaurant in de Zaanstreek." },
  { name: "Mario", what: "Italiaanse keuken." },
  { name: "Chefstable", what: "Gasten zitten aan tafel bij de koks en zien alles gebeuren." },
];

export default function Page() {
  const url = `${site.url}/${SLUG}`;
  const pageGraph = buildGraph(
    webpageNode({
      url,
      name: TITLE,
      description: DESCRIPTION,
      dateModified: publicPages["/over-maarten"],
    }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Wie zijn wij", url: `${site.url}/who-we-are` },
      { name: "Over Maarten", url },
    ]),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Oprichter en eigenaar"
        title="Maarten Hogeveen"
        intro={
          <p>
            Maarten is kok. Hij heeft meer dan twintig jaar ervaring in de horeca in en
            rond Amsterdam, eerst aan het fornuis en sinds 2017 ook als bemiddelaar tussen
            koks en keukens.
          </p>
        }
        image="/images/maarten-portrait.jpg"
        imageAlt="Maarten Hogeveen"
      >
        <IntakeButton light />
      </PageHero>

      <SplitSection
        eyebrow="In de keuken"
        title="Vijf keukens, vijf manieren van werken"
        body={
          <>
            <p>Maarten begon als jonge kok. Hij werkte onder meer bij:</p>
            <ul>
              {kitchens.map((k) => (
                <li key={k.name}>
                  <strong>{k.name}.</strong> {k.what}
                </li>
              ))}
            </ul>
            <p>
              In een Italiaanse keuken is een kok met iets anders bezig dan aan een
              chef&apos;s table. Daarom vraagt het aanvraagformulier niet alleen welke
              functie u zoekt, maar ook in wat voor zaak.
            </p>
          </>
        }
        image="/images/service-werving.jpg"
        imageAlt="Kok achter het fornuis"
      />

      {/* Quote */}
      <section className="bg-burgundy py-20 text-center text-white md:py-28">
        <div className="mx-auto max-w-container px-4">
          <blockquote className="mx-auto max-w-3xl font-serif text-2xl leading-snug text-white md:text-4xl">
            &ldquo;Ik weet wat er van een chef gevraagd wordt op zondagochtend bij 80
            covers, en ik weet welke man of vrouw daar het beste past.&rdquo;
          </blockquote>
          <p className="mt-8 font-ui text-xs uppercase tracking-[0.18em] text-cream">
            Maarten Hogeveen
          </p>
        </div>
      </section>

      <section className="bg-white py-20 md:py-28">
        <div className="prose-cs mx-auto px-4">
          <h2 className="!mt-0">Van kok naar ondernemer</h2>
          <p>
            In 2017 begon Maarten met JUSTHORECA, een Amsterdams uitzendbureau voor de
            horeca. Dat werk liep tot 2025. In datzelfde jaar begon hij Chef &amp; Serve.
            Waarom het ene stopte en het andere begon, staat bij{" "}
            <Link href="/over-chef-and-serve-horeca-uitzendbureau-amsterdam">
              hoe Chef &amp; Serve is ontstaan
            </Link>
            .
          </p>
          <h2>Wat hij nu doet</h2>
          <p>
            Samen met Gina leest Maarten de aanvragen en kiest hij wie er wordt voorgesteld.
            Koks die zich aanmelden, spreken hem of Gina voordat ze een dienst krijgen.
          </p>
          <p>
            Hoe hij zelf over het vak denkt, schreef hij op in{" "}
            <Link href="/ik-ben-maarten-chef-and-serve">een brief aan nieuwe klanten</Link>.
          </p>
        </div>
      </section>

      <ClosingCTA
        eyebrow="Direct in contact met Maarten?"
        heading="Bel hem, of stuur een aanvraag"
      />
    </>
  );
}
