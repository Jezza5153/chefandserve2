import type { Metadata } from "next";
import { Source } from "@/components/LegalSource";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "horeca-personeel-rotterdam";
const TITLE = "Horeca personeel Rotterdam: vraag hele dagen aan";
const DESCRIPTION =
  "Horeca personeel Rotterdam, 100% payroll. Vraag hele diensten op dagen achter elkaar aan: dan is de reis vanuit de Randstad de moeite waard.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const FAQS: FAQ[] = [
  {
    q: "Betaal ik in Rotterdam een ander tarief dan in Amsterdam?",
    a: "Er is geen aparte prijslijst voor Rotterdam: de vanaf-prijzen op deze site gelden per functie. Wat wel verschilt, is de reis. Vraag bij uw aanvraag naar de reiskosten en laat het bedrag samen met het tarief schriftelijk vastleggen.",
  },
  {
    q: "Hoe ver vooruit vraag ik personeel aan voor Rotterdam?",
    a: "Zodra u de datum weet. Er is geen vaste termijn, maar met een week of twee is er meer keus dan met een dag. Weet u het aantal mensen nog niet zeker, geef dan een schatting. Een ander aantal vraagt u later aan in het klantportaal, liefst ruim voor de dienst.",
  },
  {
    q: "Kan dezelfde persoon een hele week komen?",
    a: "Dat kunt u vragen. Vul in het klantportaal een startdatum en een einddatum in en schrijf in de opmerking dat u graag één persoon houdt. Beloven kunnen wij het pas als die persoon alle dagen heeft toegezegd.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/restaurant-interior.jpg",
        heroEyebrow: "Horeca personeel in Rotterdam",
        title: "Horeca personeel Rotterdam: koks en bediening",
        breadcrumbLabel: "Horeca personeel Rotterdam",
        description: DESCRIPTION,
        intro: (
          <p>
            Wij hebben geen vestiging in Rotterdam. Een kok uit Amsterdam of Utrecht is dus een deel van
            de dag onderweg. Voor drie uur werk is dat veel gevraagd, voor drie hele dagen veel
            minder. Vaak kunt u dezelfde uren zo indelen dat de reis wel uitkomt.
          </p>
        ),
        body: (
          <>
            <h2>Maak van losse uren één dienst</h2>
            <p>
              Stel: u mist een kok bij de lunch van 11.30 tot 14.30 uur en nog een voor de mise en place
              van 15.00 tot 18.00 uur. Dat zijn twee korte diensten, dus twee keer reizen. Vraag er één
              aan van 11.30 tot 18.00 uur, met een half uur pauze. U betaalt dezelfde zes uur en één
              persoon reist één keer.
            </p>
            <p>
              Dat scheelt ook in de reiskosten. Een reis kost evenveel voor vier uur werk als voor acht.
              Bij acht uur drukken die kosten half zo zwaar op elk uur. Spreek daarom een bedrag per
              dienst af in plaats van een opslag per uur.
            </p>

            <h2>Zet dagen achter elkaar</h2>
            <p>
              Een nieuwe kok zoekt op de eerste dag de zeef en de sleutel van de koelcel. Op de tweede
              dag niet meer. Bundel daarom vrije dagen van uw eigen mensen: donderdag tot en met zaterdag
              door één invaller werkt beter dan drie losse dagen door drie. Plan de eerste dag een half
              uur extra voor een rondje door de zaak.
            </p>
            <p>
              Let wel op de nacht ertussen. Tussen twee werkdagen hoort in de regel 11 uur rust te zitten,
              zegt de <Source of="restTimes">Rijksoverheid</Source> (gelezen op 22 december 2026). Wie
              tot middernacht werkt, begint de volgende dag dus niet voor 11.00 uur.
            </p>
            <p>
              Was u tevreden? Geef dat na afloop aan in het klantportaal. Bij vier of vijf sterren kunt u
              een kok als vaste favoriet vastleggen, zodat wij weten wie u graag terugziet.
            </p>

            <h2>Leg uit waar de keuken zit</h2>
            <p>
              In een toren, een evenementenhal of een pand aan de kade is de voordeur vaak niet de ingang
              voor personeel. Wie de weg niet kent, is daar zo een kwartier aan kwijt. Stuur vier dingen
              mee: de ingang voor personeel, het nummer van wie opendoet, de verdieping en waar iemand
              parkeert.
            </p>

            <h2>Wanneer u beter iemand uit de stad zoekt</h2>
            <p>
              Heeft u vanavond voor een paar uur iemand nodig, of elke dag alleen tijdens de lunchpiek?
              Dan is iemand die in Rotterdam woont de logische keus. U mag het ons altijd vragen, maar
              reken er bij zulke korte diensten niet op. Zit uw zaak in de buurt van{" "}
              <InlineLink href="/horeca-personeel-den-haag">Den Haag</InlineLink>, dan telt vooral de
              eindtijd.
            </p>
          </>
        ),
        offers: [
          { name: "Bediening", pricePerHour: site.pricing.bediening },
          { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
        ],
        faqHeading: "Vragen over werken in Rotterdam",
        faqs: FAQS,
        cta: {
          heading: "Welke dagen mist u iemand?",
          body: "Geef alle dagen in één keer door, ook als ze nog kunnen schuiven. Dan kunnen wij zoeken naar één persoon voor het hele blok.",
        },
      }}
    />
  );
}
