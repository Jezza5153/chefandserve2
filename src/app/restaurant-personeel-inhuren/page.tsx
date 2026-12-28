import type { Metadata } from "next";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "restaurant-personeel-inhuren";
const TITLE = "Restaurant personeel inhuren: plan per service";
const DESCRIPTION =
  "Huur restaurantpersoneel in voor de uren waarop u tekortkomt: voorbereiding, piek of afsluiten. Met een planning voor terras en feestdagen.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const FAQS: FAQ[] = [
  {
    q: "Kan iemand alleen voor de piekuren komen?",
    a: "Dat kunt u vragen; zet begin- en eindtijd in de toelichting. Hoe korter de dienst, hoe lastiger het is om er iemand voor te vinden. Laat iemand daarom ook helpen met opbouwen of afsluiten. Dan is de dienst langer en heeft uw eigen team minder te doen.",
  },
  {
    q: "Wat leg ik klaar voor een kok die mijn kaart niet kent?",
    a: "De kaart met per gerecht de allergenen, een foto van elk bord en een lijst met wat er al is voorbereid. Plak op de koeling wat waar ligt. Spreek ook af wie de bonnen afroept en wie beslist als iets op is.",
  },
  {
    q: "Hoe vroeg kan ik personeel aanvragen voor Kerst?",
    a: "U kunt elke datum aanvragen die nog moet komen, dus ook maanden vooruit. Doe het als uw kerstkaart en het aantal zittingen per avond vaststaan. Vraag meteen of er voor die dagen een ander tarief geldt en laat dat schriftelijk vastleggen.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/restaurant-interior.jpg",
        heroEyebrow: "Restaurant personeel",
        title: "Restaurant personeel inhuren in Amsterdam: compleet team, in loondienst",
        breadcrumbLabel: "Restaurant personeel inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            Uw reserveringen vertellen hoeveel gasten er komen. Ze vertellen niet op welk uur u handen
            tekortkomt. Zoek dat eerst uit. Misschien heeft u geen extra ober voor de hele avond nodig,
            maar iemand die om 15.00 uur groente snijdt, of die tussen 18.00 en 22.00 uur borden loopt.
          </p>
        ),
        body: (
          <>
            <h2>Loop één avond na, uur voor uur</h2>
            <p>
              Neem een drukke vrijdag en schrijf op waar het vastliep. Dit is een voorbeeld van een
              restaurant dat om 17.30 uur opent:
            </p>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Tijd</th>
                    <th scope="col">Waar loopt het vast?</th>
                    <th scope="col">Wie vraagt u?</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>14.00 tot 17.00</td>
                    <td>De voorbereiding komt niet af</td>
                    <td>Keukenhulp of commis, vanaf 14.00 uur</td>
                  </tr>
                  <tr>
                    <td>17.30 tot 19.00</td>
                    <td>Iedereen komt tegelijk binnen</td>
                    <td>Extra bediening, zodat uw eigen mensen gasten kunnen ontvangen</td>
                  </tr>
                  <tr>
                    <td>19.00 tot 21.30</td>
                    <td>Borden blijven op de pas staan</td>
                    <td>Runner, geen extra ober</td>
                  </tr>
                  <tr>
                    <td>19.00 tot 21.30</td>
                    <td>De bonnen lopen op</td>
                    <td>Kok voor de partij die achterloopt</td>
                  </tr>
                  <tr>
                    <td>22.00 tot sluit</td>
                    <td>Uw eigen team maakt elke avond overuren</td>
                    <td>Keukenhulp voor afwas en schoonmaak</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Dat zijn vijf knelpunten, geen vijf mensen. Een runner die om 17.00 uur begint, helpt eerst
              met opdekken en loopt daarna met borden. Vraag de tijden aan die uit uw eigen lijstje komen,
              met een half uur vooraf om de zaak te leren kennen. Wat de verschillende mensen in de zaal
              doen, leest u bij{" "}
              <InlineLink href="/bediening-inhuren">bediening inhuren</InlineLink>.
            </p>

            <h2>Terras: een vaste basis en een paar extra dagen</h2>
            <p>
              Een terras is een tweede zaal met langere looproutes. Tel dus niet alleen tafels, maar ook
              stappen naar de bar en de keuken. Reken op de mensen die u bij gewoon lenteweer nodig heeft
              en vraag die diensten aan voor het hele seizoen. In het klantportaal herhaalt u een
              aanvraag elke week, tot twaalf keer achter elkaar. Voor april tot en met september vult u
              het formulier dus drie keer in per vaste dag.
            </p>
            <p>
              De echte topdagen zet u daar los bovenop. Beslis vooraf wat er met de extra mensen gebeurt
              als het gaat regenen: binnen helpen, voorbereiden voor morgen, of op tijd afzeggen.
            </p>

            <h2>Feestdagen: eerst uw eigen team, dan de gaten</h2>
            <p>
              Met Kerst, Pasen, Moederdag en Koningsdag wilt u misschien open, terwijl uw eigen mensen
              liever vrij zijn. Werk in deze volgorde:
            </p>
            <ol>
              <li>Leg vast wat u serveert en hoeveel zittingen u per avond draait.</li>
              <li>Vraag uw eigen mensen wie er werkt.</li>
              <li>Zet uw eigen mensen op de plekken waar men de zaak moet kennen: kassa, pas en deur.</li>
              <li>Vraag voor de rest iemand aan, per functie en met tijden.</li>
            </ol>
            <p>
              Een korte kaart met vaste gangen kan meer helpen dan een extra kok. Een invaller leert zes
              borden in een middag, geen dertig.
            </p>
          </>
        ),
        offers: [
          { name: "Keukenhulp", pricePerHour: site.pricing.keukenhulp },
          { name: "Bediening", pricePerHour: site.pricing.bediening },
          { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
        ],
        faqHeading: "Vragen van restaurants",
        faqs: FAQS,
        cta: {
          heading: "Op welk uur komt u handen tekort?",
          body: "Zet dat uur in uw aanvraag, met de functie en de datum. Het aantal couverts erbij helpt ons kiezen.",
        },
      }}
    />
  );
}
