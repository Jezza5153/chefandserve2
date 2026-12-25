import type { Metadata } from "next";
import Link from "next/link";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "kok-inhuren-amsterdam";
const TITLE = "Kok inhuren Amsterdam, 100% loondienst";
const DESCRIPTION =
  "Een commis werkt mee met uw koks, een chef de partie draait zelf een post. Welke kok past bij uw dienst, en wat moet hij bij aankomst weten?";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const { commis, chefDePartie, sousChef } = site.pricing;
const SHIFT_HOURS = 6;

const faqs: FAQ[] = [
  {
    q: "Kan ik een ingehuurde kok alleen in de keuken laten staan?",
    a: "Ja, als u een chef de partie of sous-chef vraagt die alleen werken gewend is, en dat ook in de aanvraag zet. Laat de eerste keer iemand een halfuur meelopen die weet waar alles ligt. Een commis laat u niet alleen staan.",
  },
  {
    q: "Neemt een kok zijn eigen messen mee?",
    a: "Spreek dat per dienst af. Zet in de aanvraag of er in uw keuken goede messen liggen of dat de kok ze zelf moet meenemen. Wat iemand moet meebrengen, bewaren wij bij uw bedrijf, zodat de volgende kok het ook weet.",
  },
  {
    q: "Betaal ik ook voor het halfuur waarin een kok de keuken leert kennen?",
    a: "Ja, dat is werktijd, net als het opruimen na de service. De pauze telt niet mee. Na de dienst ziet u in het klantportaal de geplande en de gewerkte tijden en geeft u akkoord, of u schrijft waarom u het er niet mee eens bent.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/chef-portrait.jpg",
        heroEyebrow: "Kok inhuren Amsterdam",
        title: "Kok in loondienst inhuren in Amsterdam",
        breadcrumbLabel: "Kok inhuren Amsterdam",
        description: DESCRIPTION,
        intro: (
          <p>
            Begin met één vraag: is er iemand die het werk uitdeelt? Zo ja, dan kan een commis genoeg
            zijn. Zo nee, dan zoekt u iemand die zelf ziet wat er moet gebeuren.
          </p>
        ),
        body: (
          <>
            <h2>Welke kok past bij welke dienst?</h2>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th>De dienst</th>
                    <th>De kok</th>
                    <th>Waarom</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Voorbereiden overdag, met uw kok erbij</td>
                    <td>Commis</td>
                    <td>Snijdt, weegt en vult aan. Heeft iemand nodig die zegt wat eerst moet.</td>
                  </tr>
                  <tr>
                    <td>Lunch met een korte kaart, twee mensen</td>
                    <td>Chef de partie met een commis</td>
                    <td>Een van de twee moet kunnen beslissen als de bonnen oplopen.</td>
                  </tr>
                  <tr>
                    <td>Avond op één post</td>
                    <td>Chef de partie</td>
                    <td>Maakt de eigen mise en place en houdt de post bij.</td>
                  </tr>
                  <tr>
                    <td>Alleen in de keuken, van openen tot afsluiten</td>
                    <td>Chef de partie of sous-chef</td>
                    <td>Komt bestellen erbij, vraag dan een sous-chef.</td>
                  </tr>
                  <tr>
                    <td>Drukke avond zonder uw eigen chef</td>
                    <td>Sous-chef</td>
                    <td>
                      Leidt de ploeg. Lees <Link href="/chef-inhuren">hoe u een chef brieft</Link>.
                    </td>
                  </tr>
                  <tr>
                    <td>Alleen snijwerk, afwas of schoonmaak</td>
                    <td>Geen kok</td>
                    <td>
                      Daarvoor vraagt u <Link href="/keuken-personeel-inhuren">een keukenhulp</Link>.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Te laag inhuren kost u de avond, te hoog inhuren kost u geld. Tussen de laagste
              tarieven van een commis en een chef de partie zit {chefDePartie - commis} euro per uur.
              Op een dienst van zes uur is dat {(chefDePartie - commis) * SHIFT_HOURS} euro.
            </p>

            <h2>Wat een kok moet weten als hij aankomt</h2>
            <p>
              Een kok die uw keuken niet kent, kan al een kwartier kwijt zijn vóór de eerste bon. Aan
              de verkeerde kant van het pand aanbellen, zijn fiets niet kwijt kunnen, zoeken naar de
              koeling. Dit voorkomt het:
            </p>
            <h3>Voor de deur</h3>
            <ul>
              <li>Het adres én de ingang: “de groene deur om de hoek, bel bij Keuken”.</li>
              <li>De naam en het mobiele nummer van wie er opendoet.</li>
              <li>Waar een fiets kan staan. Komt de kok met de auto: waar hij parkeert en wie dat betaalt.</li>
              <li>Of de keuken in het souterrain of een verdieping hoger zit, en waar hij zich omkleedt.</li>
            </ul>
            <h3>In de keuken</h3>
            <ul>
              <li>De post, de kaart en een lijst van wat al klaar is en wat nog moet.</li>
              <li>Waar de lijst met allergenen hangt en wie vragen van gasten beantwoordt.</li>
              <li>Wie de bonnen afroept, en in welke taal.</li>
            </ul>
            <h3>Aan het eind</h3>
            <ul>
              <li>Hoe de post eruitziet als hij klaar is, en wat er gelabeld de koeling in gaat.</li>
              <li>Wie van u de uren goedkeurt.</li>
              <li>Hoe laat de dienst echt stopt, zodat de kok zijn trein of nachtbus kan kiezen.</li>
            </ul>
            <p>
              U hoeft dit niet elke keer opnieuw te sturen. Waar iemand zich meldt, waar hij parkeert,
              wat hij draagt en wat hij meeneemt, bewaren wij bij uw bedrijf. De kok ziet het bij zijn
              dienst.
            </p>
          </>
        ),
        offers: [
          { name: "Commis de cuisine", pricePerHour: commis },
          { name: "Chef de partie", pricePerHour: chefDePartie },
          { name: "Sous-chef", pricePerHour: sousChef },
        ],
        faqHeading: "Vragen over een kok inhuren",
        faqs,
        cta: {
          heading: "Voor welke dienst zoekt u een kok?",
          body: "Zet in het formulier de post, de tijden en of de kok alleen staat. Weet u het niveau niet, beschrijf dan het werk. Mailen of bellen kan ook.",
        },
      }}
    />
  );
}
