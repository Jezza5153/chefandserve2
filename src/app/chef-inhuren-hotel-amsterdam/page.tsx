import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { Source, SourcesChecked } from "@/components/LegalSource";
import { PageHero } from "@/components/PageHero";
import { TrustBanner } from "@/components/TrustBanner";
import { hotelPillarFaqs } from "@/lib/faqs";
import { serviceNode } from "@/lib/jsonld";
import { articleNode, breadcrumbNode, buildGraph, faqPageNode, webpageNode } from "@/lib/schema";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

const SLUG = "chef-inhuren-hotel-amsterdam";
const TITLE = "Chef inhuren voor uw hotel in Amsterdam";
const DESCRIPTION =
  "Ontbijt, banqueting en à la carte vragen elk een andere kok, op een ander uur van de dag. Per onderdeel leest u wie u zoekt en wat u regelt.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const offers = [
  { name: "Commis de cuisine", pricePerHour: site.pricing.commis },
  { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
  { name: "Sous-chef", pricePerHour: site.pricing.sousChef },
  { name: "Chef de cuisine", pricePerHour: site.pricing.chefDeCuisine },
];

export default function HotelPillarPage() {
  const url = `${site.url}/${SLUG}`;

  const pageGraph = buildGraph(
    articleNode({
      url,
      headline: TITLE,
      description: DESCRIPTION,
      datePublished: "2026-04-20",
      dateModified: publicPages["/chef-inhuren-hotel-amsterdam"],
      image: `${site.url}/images/hotel-banquet.jpg`,
    }),
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Chef inhuren hotel Amsterdam", url },
    ]),
    faqPageNode({ url, faqs: hotelPillarFaqs }),
    serviceNode({
      url,
      name: "Chef inhuren voor hotel in Amsterdam",
      type: "Chef inhuren",
      description: DESCRIPTION,
      offers,
    }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Gids: hotels in Amsterdam"
        title={TITLE}
        intro={<p>{DESCRIPTION}</p>}
        image="/images/hotel-banquet.jpg"
        imageAlt="Hotel banqueting in Amsterdam"
      >
        <IntakeButton light />
      </PageHero>

      <article className="mx-auto max-w-3xl px-4 py-20 md:py-28">
        <TrustBanner />

        <div className="prose-cs mt-10">
          <p className="lead">
            Een hotelkeuken is drie keukens in één. Wie snel en rustig zestig eieren bakt, is niet
            vanzelf goed in een diner voor tweehonderd. Vraag daarom niet “een hotelkok voor drie
            dagen”, maar vraag per onderdeel aan.
          </p>

          <h2>Ontbijt: alleen openen, om vijf uur</h2>
          <p>
            <strong>Wie u zoekt.</strong> Staat de kok alleen, vraag dan een chef de partie die eerder
            ontbijt heeft gedraaid. Is uw eigen ontbijtkok er ook, dan kan een commis het buffet
            aanvullen terwijl uw kok de eieren doet.
          </p>
          <p>
            <strong>Wat u regelt.</strong> Een ontbijt kan al misgaan vóór het eerste ei: de deur zit
            dicht, de oven staat op een tijdklok, de broodlevering staat nog buiten. Schrijf op:
          </p>
          <ul>
            <li>wie de kok binnenlaat en hoe het alarm werkt;</li>
            <li>hoe laat het buffet open moet, en wat dan als laatste op tafel komt;</li>
            <li>hoeveel gasten er zijn, en hoe laat groepen aan tafel gaan;</li>
            <li>wat de kok na het ontbijt nog voorbereidt voor de lunch.</li>
          </ul>
          <p>
            Bij het buffet moeten gasten per gerecht kunnen nagaan welke allergenen erin zitten, ook als
            niemand vooraf een allergie heeft gemeld. Dat kan met kaartjes, met een lijst, of met een
            bordje dat naar een medewerker verwijst die het antwoord meteen heeft,{" "}
            <Source of="allergensAtBuffet">legt KHN uit</Source>. Om welke veertien het gaat, staat bij
            de <Source of="allergens">NVWA</Source>. Geef de kok uw lijst en spreek af dat hij het meldt
            als hij een ander product gebruikt. Dan klopt de lijst namelijk niet meer.
          </p>

          <h2>Banqueting: het werk zit in de dag ervoor</h2>
          <p>
            <strong>Wie u zoekt.</strong> Eén sous-chef die de planning maakt en de uitgifte leidt, met
            koks en keukenhulpen die in een rij kunnen werken. Een diner van drie gangen voor 150 gasten
            is 450 borden. Die maakt niemand op volgorde van binnenkomst op.
          </p>
          <p>
            <strong>Wat u regelt.</strong> Stuur het functieblad mee met de aanvraag. Daar moet in elk
            geval op staan:
          </p>
          <ul>
            <li>het aantal gasten, en tot welke dag dat nog kan veranderen;</li>
            <li>het menu, met het aantal vegetarische borden en diëten;</li>
            <li>het tijdschema, met de toespraken erin;</li>
            <li>waar wordt opgemaakt, en hoe ver dat van de zaal is;</li>
            <li>welke ovens en warmhoudkasten u dan echt vrij heeft.</li>
          </ul>
          <p>
            Vraag de sous-chef ook voor de dag ervoor. Dan kent hij uw ovens en uw mensen, en staat
            alles wat koud is al klaar.
          </p>

          <h2>À la carte en roomservice: één post, veel onderbrekingen</h2>
          <p>
            <strong>Wie u zoekt.</strong> Een chef de partie die een post draait en rustig blijft als er
            tussen twee tafels een clubsandwich voor kamer 412 door moet. Is uw eigen chef er die avond
            niet, vraag dan een sous-chef.
          </p>
          <p>
            <strong>Wat u regelt.</strong> Spreek af wie de roomservice kookt en wat er voorgaat. Maak een
            korte kaart voor na tienen, met gerechten die één kok alleen kan maken. En meld het als er een
            groep in het restaurant eet: dertig keer hetzelfde om half acht is een kleine banqueting, geen
            à la carte.
          </p>

          <h2>Dezelfde kok voor het diner en het ontbijt?</h2>
          <p>
            Bijna nooit. Na een werkdag hoort een kok 11 uur achter elkaar rust te hebben. Eén keer per
            zeven dagen mag dat 8 uur zijn als het werk dat nodig maakt, volgens de{" "}
            <Source of="restTimes">regels van de Rijksoverheid</Source>. Wie om 23.30 uur klaar is met uw
            banket, begint dus op zijn vroegst om 10.30 uur, en bij die uitzondering om 7.30 uur. Voor
            een ontbijt dat om 7.00 uur opengaat, zoekt u een tweede kok.
          </p>
          <SourcesChecked on="2026-12-22" />

          <h2>Een hele week overzien</h2>
          <p>
            Vraagt u voor meer onderdelen tegelijk aan, dan ziet u ze in het klantportaal per week bij
            elkaar: welke dienst rond is, wie er komt en waar nog iemand voor wordt gezocht. Een vaste
            ontbijtdienst laat u elke week terugkomen. Na elke dienst keurt u de uren goed.
          </p>
          <p>
            Verandert het aantal gasten nog, geef het dan door zodra u het weet. Een extra kok of een
            ander begin blijft een verzoek tot wij het bevestigen, want de kok rekent op de oude
            afspraak.
          </p>

          <h2>Wat kost een chef voor uw hotel?</h2>
          <ul>
            {offers.map(({ name, pricePerHour }) => (
              <li key={name}>
                {name}: vanaf €{pricePerHour} per uur
              </li>
            ))}
          </ul>
          <p>
            Dit zijn onze laagste tarieven, all-in en excl. btw. Een ontbijt begint vroeg en een banket
            eindigt laat: vraag bij de aanvraag of er voor die uren een toeslag geldt, en laat het in de
            bevestiging zetten. Zoekt u een patissier of executive chef, dan hoort u de prijs bij uw
            aanvraag.
          </p>

          <h2>Verder lezen</h2>
          <ul>
            <li>
              Mensen voor de zaal, het ontbijt en roomservice:{" "}
              <Link href="/hotel-personeel-inhuren">hotelpersoneel inhuren</Link>.
            </li>
            <li>
              Een besloten diner in een suite of boardroom:{" "}
              <Link href="/premium-kok-inhuren-hotel-restaurant">private dining</Link>.
            </li>
            <li>
              Uw plichten als u via een bureau inhuurt, en wat er in 2027 verandert:{" "}
              <Link href="/payroll-chef-inhuren">de gids over payroll</Link>.
            </li>
          </ul>
        </div>

        <FAQAccordion faqs={hotelPillarFaqs} heading="Vragen over koks in hotels" />
      </article>

      <ClosingCTA
        heading="Voor welk onderdeel zoekt u een kok?"
        body="Doe per onderdeel een aanvraag: ontbijt, banqueting of restaurant. Een functieblad mag u mailen. Bellen kan ook."
      />
    </>
  );
}
