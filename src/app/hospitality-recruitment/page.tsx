import type { Metadata } from "next";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";

const SLUG = "hospitality-recruitment";
const TITLE = "Hospitality recruitment: horecapersoneel in vaste dienst";
const DESCRIPTION =
  "Zoekt u een kok of leidinggevende in vaste dienst? Lees wat er anders is dan inhuren per dienst en wat u vooraf afspreekt.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

/** Trial period and earlier contracts: ondernemersplein.overheid.nl and khn.nl. */
const FAQS: FAQ[] = [
  {
    q: "Mag ik een ingehuurde kok zelf in dienst nemen?",
    a: "Ja, maar overleg eerst met ons. Volgens artikel 11 van onze voorwaarden betaalt u 5.000 euro, zonder btw, als u iemand binnen twaalf maanden na de eerste plaatsing in dienst neemt. Schriftelijk iets anders afspreken kan, dus doe dat voordat u een contract aanbiedt.",
  },
  {
    q: "Mag ik een proeftijd afspreken met iemand die al via een bureau bij mij werkte?",
    a: "Meestal niet, als het om hetzelfde of vergelijkbaar werk gaat. U geldt dan als opvolgende werkgever en u kent elkaar al. Vraagt de nieuwe functie duidelijk andere vaardigheden of verantwoordelijkheden, dan mag het wel.",
  },
  {
    q: "Hoe lang mag de proeftijd zijn bij een nieuw contract?",
    a: "Bij een contract van zes maanden of korter mag er geen proeftijd in staan. Duurt het langer dan zes maanden maar korter dan twee jaar, dan is een maand het maximum. Bij twee jaar of langer en bij een vast contract is dat twee maanden. Zet de proeftijd op papier, anders geldt hij niet. Volgt u een cao, kijk dan ook daarin: voor tijdelijke contracten kan die iets anders regelen.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/maarten-portrait.jpg",
        heroEyebrow: "Hospitality recruitment",
        title: "Hospitality recruitment: iemand voor een vaste plek",
        breadcrumbLabel: "Hospitality recruitment",
        description: DESCRIPTION,
        intro: (
          <p>
            Met inhuren per dienst dicht u een gat in het rooster. Een vaste plek vult u beter met iemand
            die bij u in dienst komt. Dan bent u zelf de werkgever, met het contract, het loon en het
            verzuim die daarbij horen. U kunt die zoekvraag bij ons neerleggen: kies in het
            aanvraagformulier ‘Werving &amp; selectie’.
          </p>
        ),
        body: (
          <>
            <h2>Wat is het verschil met inhuren?</h2>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Waar u op let</th>
                    <th scope="col">Per dienst inhuren</th>
                    <th scope="col">In vaste dienst</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>U betaalt</td>
                    <td>Een uurtarief aan ons, voor gewerkte uren</td>
                    <td>Loon en werkgeverslasten, voor de uren in het contract</td>
                  </tr>
                  <tr>
                    <td>Bij ziekte</td>
                    <td>Wij zoeken iemand anders</td>
                    <td>U betaalt loon door en regelt vervanging</td>
                  </tr>
                  <tr>
                    <td>Stoppen</td>
                    <td>Geen nieuwe dienst aanvragen</td>
                    <td>Volgens het contract en het ontslagrecht</td>
                  </tr>
                  <tr>
                    <td>Past bij</td>
                    <td>Pieken, ziekte, een seizoen</td>
                    <td>Een plek die elke week openstaat</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h2>Eerst samen werken, dan beslissen</h2>
            <p>
              U kunt iemand eerst een tijd per dienst inhuren en daarna een contract aanbieden. Dan heeft u
              elkaar al op een drukke zaterdag meegemaakt. Houd wel rekening met de regels: de tijd
              via een bureau kan meetellen als u later tijdelijke contracten geeft. Daardoor kan een
              contract eerder een vast contract worden dan u had bedoeld. Vraag het bureau dus hoe lang en
              op welke contracten iemand heeft gewerkt. Meer uitleg staat bij{" "}
              <InlineLink href="https://khn.nl/veelgestelde-vragen/waar-moet-ik-aan-denken-als-ik-een-uitzendkracht-in-dienst-wil-nemen-1">
                Koninklijke Horeca Nederland
              </InlineLink>
              , en over de proeftijd bij{" "}
              <InlineLink href="https://ondernemersplein.overheid.nl/proeftijd-afspreken-met-een-werknemer/">
                Ondernemersplein
              </InlineLink>
              . Beide gelezen op 22 december 2026.
            </p>

            <h2>Spreek dit af voordat wij gaan zoeken</h2>
            <p>
              Voor werving hebben wij geen vaste prijs op deze site staan, en onze algemene voorwaarden
              gaan over inhuren. Leg daarom vooraf schriftelijk vast wat u betaalt en wanneer, hoe lang wij
              zoeken en wat er gebeurt als iemand na een paar maanden weer vertrekt. Stuur zelf de functie,
              het aantal uren, het loon dat u kunt bieden en de vaste werkdagen mee. Zonder die vier kan
              een kandidaat niet kiezen.
            </p>
          </>
        ),
        faqHeading: "Vragen over in dienst nemen",
        faqs: FAQS,
        cta: {
          heading: "Zoekt u iemand om te blijven?",
          body: "Kies ‘Werving & selectie’ in het formulier en zet de functie, de uren en het loon in de toelichting.",
        },
      }}
    />
  );
}
