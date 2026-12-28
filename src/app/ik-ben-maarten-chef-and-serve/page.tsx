import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero, SectionLabel } from "@/components/PageHero";
import {
  articleNode,
  breadcrumbNode,
  buildGraph,
  webpageNode,
} from "@/lib/schema";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

const SLUG = "ik-ben-maarten-chef-and-serve";
const TITLE = "Ik ben Maarten: waarom ik opnieuw begon";
const DESCRIPTION =
  "Een brief van Maarten Hogeveen aan wie voor het eerst personeel bij hem aanvraagt: wat de keuken hem leerde, waarom hij opnieuw begon en wat hij belooft.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

export default function Page() {
  const url = `${site.url}/${SLUG}`;
  const pageGraph = buildGraph(
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    articleNode({
      url,
      headline: TITLE,
      description: DESCRIPTION,
      datePublished: "2025-12-01",
      dateModified: publicPages["/ik-ben-maarten-chef-and-serve"],
      byFounder: true,
    }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Over Maarten", url: `${site.url}/over-maarten` },
      { name: "Ik ben Maarten", url },
    ]),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Een brief"
        title="Ik ben Maarten"
        intro={
          <p>
            Voor wie wil weten met wie hij zaken doet: wat ik in de keuken heb geleerd,
            waarom ik opnieuw ben begonnen en waar u mij aan mag houden.
          </p>
        }
        image="/images/maarten-portrait.jpg"
        imageAlt="Maarten Hogeveen"
        size="tall"
      >
        <IntakeButton light />
      </PageHero>

      <article className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-2xl px-4">
          <div className="prose-cs prose-lg">
            <p className="lead">
              Ik ben jong in de keuken gaan staan, in ouderwetse brigades. Leren was doen,
              en goed kijken.
            </p>
            <p>
              Eén ding is mij altijd bijgebleven: als de mise en place niet klopt, klopt
              de avond niet. Dat geldt voor saus, en het geldt ook voor mensen. Een kok
              die om vijf uur binnenkomt en niet weet bij wie hij moet zijn, waar zijn
              partij is en wat er vanavond op de kaart staat, loopt om negen uur nog
              achter. Hoe goed hij ook is.
            </p>
            <p>
              Verwacht dus dat ik vragen stel. Wat voor keuken is het? Wie staat er naast
              de kok? Wat ging er de vorige keer mis? Dat kost een paar minuten aan de
              telefoon en het kan u een avond schelen.
            </p>

            <h2>Waarom ik opnieuw begon</h2>
            <p>
              Acht jaar lang bracht ik met JUSTHORECA koks en keukens bij elkaar. De
              meeste van die koks werkten als zelfstandige. In 2025 kon dat niet meer op de
              manier waarop wij het deden. Ik kon doorgaan en hopen dat het goed ging, of
              stoppen en het anders opbouwen. Ik heb voor het tweede gekozen.
            </p>
            <p>
              Dat is Chef &amp; Serve: <strong>100% loondienst</strong>. Wij zijn de
              werkgever van iedereen die we plaatsen. Wij betalen het loon. Wij dragen de
              premies af. Wij regelen vakantie en doorbetaling bij ziekte.
            </p>
          </div>
        </div>
      </article>

      {/* The promise — burgundy band */}
      <section className="bg-burgundy py-20 text-white md:py-28">
        <div className="mx-auto max-w-container px-4 text-center">
          <SectionLabel tone="cream">Wat ik beloof</SectionLabel>
          <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-white md:text-5xl">
            Hier mag u mij aan houden
          </h2>

          <ol className="mx-auto mt-12 max-w-3xl space-y-4 text-left text-white/90 md:text-lg">
            {[
              "Ik neem het eerste gesprek met elke nieuwe klant zelf",
              "Wij kijken naar wat iemand kan, niet alleen of hij vrij is",
              "Wordt iemand ziek, dan gaan wij meteen op zoek naar een ander",
              "Heb ik niemand die past, dan zeg ik dat",
              "Wij worden niet groter dan we persoonlijk kunnen aanvoelen",
            ].map((p, i) => (
              <li key={p} className="flex items-start gap-4">
                <span aria-hidden="true" className="font-serif text-2xl text-cream">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span>{p}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Bel me — final personal */}
      <article className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-2xl px-4">
          <div className="prose-cs prose-lg">
            <h2 className="!mt-0">Bel me</h2>
            <p>
              Zoekt u een kok of iemand voor de bediening, bel me dan en vertel hoe een
              gewone dienst bij u loopt. Daar begin ik.
            </p>
            <p className="text-xl">
              <strong>
                <a href={`tel:${site.phone}`} className="text-burgundy underline-offset-4 hover:underline">
                  {site.phoneDisplay}
                </a>
              </strong>
              {" · "}
              <a href={`mailto:${site.email}`} className="text-burgundy underline-offset-4 hover:underline">
                {site.email}
              </a>
            </p>
            <p>Maarten</p>

            <hr className="my-12 border-gray-200" />

            <p className="text-sm">
              Verder lezen:{" "}
              <Link href="/over-maarten" className="text-burgundy underline-offset-4 hover:underline">
                in welke keukens ik werkte
              </Link>
              {" · "}
              <Link href="/who-we-are" className="text-burgundy underline-offset-4 hover:underline">
                wie wat doet bij een dienst
              </Link>
            </p>
          </div>
        </div>
      </article>

      <ClosingCTA eyebrow="Liever eerst schrijven?" heading="Stuur uw aanvraag" />
    </>
  );
}
