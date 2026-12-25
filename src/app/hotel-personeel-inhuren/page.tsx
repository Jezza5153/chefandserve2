import type { Metadata } from "next";
import Link from "next/link";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "hotel-personeel-inhuren";
const TITLE = "Hotelpersoneel inhuren voor zaal en bediening";
const DESCRIPTION =
  "Bediening, runners en hosts voor ontbijt, banket en roomservice huurt u per dienst in. Met een draaiboek van één pagina werken ze meteen mee.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const faqs: FAQ[] = [
  {
    q: "Kan iemand het ontbijt doen en daarna de lunch?",
    a: "Dat kan, als u er één doorlopende dienst van maakt. Zet in de aanvraag hoe laat de wissel is en wanneer de pauze valt. Zit er een paar uur tussen, vraag dan twee mensen aan of bespreek het eerst met ons.",
  },
  {
    q: "Hoe goed moet de bediening Engels spreken?",
    a: "Dat geeft u per functie aan. Wie bestellingen opneemt of roomservice brengt, voert een gesprek met de gast. Wie alleen borden uitloopt, moet vooral de tafelnummers en de instructies van uw zaalleiding begrijpen.",
  },
  {
    q: "Sturen jullie ook mensen voor de receptie of housekeeping?",
    a: "Vraag het ons per periode, want deze functies staan niet in de lijst van het formulier. Kies daar “Anders / weet ik nog niet” en beschrijf het werk, de dagen en de tijden. Wij laten u weten of wij er iemand voor hebben.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/service-teams.jpg",
        heroEyebrow: "Hotelpersoneel",
        title: "Hotelpersoneel inhuren in Amsterdam voor zaal en bediening",
        breadcrumbLabel: "Hotelpersoneel inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            In een hotel ziet de gast het verschil niet tussen uw vaste ploeg en iemand die vandaag
            invalt. Hij vraagt gewoon waar de ontbijtzaal is. Een invaller heeft dus meer nodig dan een
            tafelindeling.
          </p>
        ),
        body: (
          <>
            <h2>Wie zet u waar neer?</h2>
            <h3>Ontbijt</h3>
            <p>
              Zet één host bij de deur met de kamerlijst. Die vinkt af, wijst een tafel en houdt de rij
              kort. De rest schenkt koffie, ruimt af en vertelt de keuken wat er op het buffet opraakt.
            </p>
            <h3>Banket</h3>
            <p>
              Hier telt dat een hele tafel tegelijk eten krijgt. Reken per ronde uit hoeveel borden er
              gaan en hoe ver de keuken is. Runners lopen, bediening schenkt en ruimt af, en één
              zaalleider van uw hotel geeft het teken.
            </p>
            <h3>Roomservice</h3>
            <p>
              Eén persoon, alleen op de gang en aan de deur van een gast. Kies daarvoor iemand die uw
              hotel al kent, en zet de ingehuurde kracht op zijn plek in het restaurant.
            </p>
            <p>
              Het tarief op deze pagina is dat voor bediening. Voor runners en hosts vraagt u de prijs bij
              uw aanvraag.
            </p>

            <h2>Een draaiboek op één pagina</h2>
            <p>
              Stuur het de dag ervoor, met de namen van uw eigen mensen erin. Dit is een voorbeeld voor
              een diner met 80 gasten:
            </p>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th>Tijd</th>
                    <th>Wat</th>
                    <th>Wie</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>16.30</td>
                    <td>Melden bij de personeelsingang, omkleden</td>
                    <td>Iedereen</td>
                  </tr>
                  <tr>
                    <td>16.45</td>
                    <td>Tien ronde tafels van acht dekken, water en brood klaarzetten</td>
                    <td>Bediening</td>
                  </tr>
                  <tr>
                    <td>17.45</td>
                    <td>Briefing: menu, tafelnummers, wie een allergie heeft en waar die zit</td>
                    <td>Iedereen, met de keuken</td>
                  </tr>
                  <tr>
                    <td>18.00</td>
                    <td>Ontvangst met een glas, jassen aannemen</td>
                    <td>Host en bediening</td>
                  </tr>
                  <tr>
                    <td>19.00</td>
                    <td>Voorgerecht, de hoofdtafel eerst</td>
                    <td>Runners</td>
                  </tr>
                  <tr>
                    <td>19.40</td>
                    <td>Toespraak: niemand loopt door de zaal</td>
                    <td>Zaalleiding geeft het teken</td>
                  </tr>
                  <tr>
                    <td>22.30</td>
                    <td>Afruimen, glazen tellen, eindtijden opschrijven</td>
                    <td>Bediening</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h2>Wat een invaller in een hotel nooit vanzelf weet</h2>
            <ul>
              <li>Of het ontbijt in de kamerprijs zit, en hoe dat op de lijst staat.</li>
              <li>Hoe een gast iets op de kamer laat zetten, en wat er dan op de bon moet.</li>
              <li>Wie een klacht overneemt. Eén naam, met een telefoonnummer.</li>
              <li>
                Wat hij zegt als een gast naar noten of gluten vraagt: nooit gokken, altijd de keuken
                vragen.
              </li>
              <li>Waar het toilet, de lift en de nooduitgang zijn.</li>
            </ul>

            <h2>Ook koks nodig, of bediening buiten het hotel?</h2>
            <p>
              Voor de keuken is er een eigen gids:{" "}
              <Link href="/chef-inhuren-hotel-amsterdam">koks voor ontbijt, banqueting en restaurant</Link>
              . In een restaurant of op een feest werkt bediening anders; daarover gaat{" "}
              <Link href="/bediening-inhuren">bediening inhuren</Link>.
            </p>
          </>
        ),
        offers: [{ name: "Bediening", pricePerHour: site.pricing.bediening }],
        faqHeading: "Vragen over hotelpersoneel",
        faqs,
        cta: {
          heading: "Wanneer is uw zaal vol?",
          body: "Zet in het formulier de datum, het aantal gasten en hoeveel bediening, runners en hosts u zoekt. Een draaiboek mag u mailen. Bellen kan ook.",
        },
      }}
    />
  );
}
