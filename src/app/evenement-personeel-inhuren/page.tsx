import type { Metadata } from "next";
import { Source } from "@/components/LegalSource";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "evenement-personeel-inhuren";
const TITLE = "Evenement personeel inhuren: hoeveel mensen?";
const DESCRIPTION =
  "Evenement personeel inhuren in loondienst: reken uit hoeveel mensen u nodig heeft en van hoe laat tot hoe laat. Met een voorbeeld voor 120 gasten.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const FAQS: FAQ[] = [
  {
    q: "Kan ik het team nog kleiner maken als er gasten afvallen?",
    a: "Vraag dat zodra u het weet. Onze voorwaarden regelen wat een dienst afzeggen kost: meer dan 48 uur vooraf niets, daarna een deel of alles. Over één of twee mensen minder staat er niets apart in, dus spreek dat vooraf schriftelijk af. Laat uw gasten zich ruim voor die 48 uur aanmelden.",
  },
  {
    q: "Wie stuurt het ingehuurde team aan op de avond zelf?",
    a: "Dat doet u. Wie via ons komt, werkt onder uw leiding. Wijs één persoon aan voor de zaal en één voor de keuken, en zet die namen in de aanvraag. Heeft u niemand voor de keuken, vraag dan een sous chef aan en zeg erbij dat die de leiding krijgt.",
  },
  {
    q: "Hoeveel pauze plan ik in bij een lange dienst?",
    a: "Wie langer dan 5,5 uur werkt, heeft volgens de wet recht op minstens 30 minuten pauze. Bij meer dan 10 uur is dat 45 minuten. Opsplitsen mag, in stukken van minstens een kwartier. Plan de pauze tussen twee gangen of voor de gasten komen, niet tijdens het uitserveren.",
  },
  {
    q: "Het feest loopt uit. Kan iemand langer blijven?",
    a: "Vraag het aan de persoon zelf, op tijd en niet pas bij de garderobe. De echte eindtijd komt in de urenopgave, en die keurt u goed. U betaalt dus de uren die er zijn gewerkt. Verwacht u dat het later wordt, plan dan liever twee mensen met een late eindtijd dan een heel team dat moet blijven.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/catering-event.jpg",
        heroEyebrow: "Evenement personeel",
        title: "Evenement personeel inhuren: team en tijdlijn voor één avond",
        breadcrumbLabel: "Evenement personeel inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            Het aantal gasten zegt nog niet hoeveel mensen u nodig heeft. Bij 120 gasten aan tafel moeten
            er 120 borden tegelijk uit. Bij 120 gasten met een glas in de hand niet. Reken dus met het
            drukste moment, en deel daarna de uren eromheen in.
          </p>
        ),
        body: (
          <>
            <h2>Reken met het drukste moment</h2>
            <p>
              <strong>Diner aan tafel.</strong> U wilt een gang van 120 borden in tien minuten op tafel.
              Iemand draagt drie borden en is na twee minuten terug. In tien minuten loopt één persoon dus
              vijf keer en brengt vijftien borden. 120 gedeeld door 15 is acht mensen. Komen er 160 gasten,
              dan zijn het er elf.
            </p>
            <p>
              <strong>Hapjes bij een borrel.</strong> 120 gasten met zes hapjes is 720 hapjes. Op een blad
              passen er twintig, dus dat zijn 36 rondes. Duurt een ronde tien minuten en de borrel twee uur,
              dan loopt één persoon er twaalf. U heeft drie mensen nodig voor de hapjes, los van wie de
              drankjes doet.
            </p>
            <p>
              Meet de looptijd in de zaal zelf. Ligt de keuken een verdieping lager, dan wordt twee
              minuten al snel vier, en acht mensen worden er zestien.
            </p>

            <h2>Voorbeeld: diner voor 120 gasten</h2>
            <p>
              Dit is een rekenvoorbeeld, geen echt evenement en geen offerte. Het gaat uit van drie gangen,
              een keuken naast de zaal en een eigen zaalleider die niet is meegeteld.
            </p>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Wie</th>
                    <th scope="col">Van en tot</th>
                    <th scope="col">Uren samen, zonder pauze</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>1 sous chef die de keuken leidt</td>
                    <td>13.00 tot 22.00</td>
                    <td>8,5</td>
                  </tr>
                  <tr>
                    <td>2 chefs de partie</td>
                    <td>13.00 tot 22.00</td>
                    <td>17</td>
                  </tr>
                  <tr>
                    <td>2 keukenhulpen</td>
                    <td>15.00 tot 24.00</td>
                    <td>17</td>
                  </tr>
                  <tr>
                    <td>4 bediening, van dekken tot afruimen</td>
                    <td>16.00 tot 24.00</td>
                    <td>30</td>
                  </tr>
                  <tr>
                    <td>4 bediening, alleen het diner</td>
                    <td>17.30 tot 22.30</td>
                    <td>20</td>
                  </tr>
                  <tr>
                    <td>
                      <strong>13 mensen</strong>
                    </td>
                    <td>13.00 tot 24.00</td>
                    <td>
                      <strong>92,5</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Hoeveel pauze iemand minstens krijgt, staat bij de{" "}
              <Source of="breaks">Rijksoverheid</Source>, gelezen op 22 december 2026. De avond zelf ziet
              er dan zo uit:
            </p>
            <ul>
              <li>
                <strong>13.00</strong> Koks pakken uit en bereiden voor.
              </li>
              <li>
                <strong>16.00</strong> De eerste vier van de bediening dekken de tafels.
              </li>
              <li>
                <strong>17.30</strong> Iedereen is er. Korte briefing: wie loopt welke tafels, wie heeft een
                allergie gemeld.
              </li>
              <li>
                <strong>18.00</strong> Ontvangst met een drankje.
              </li>
              <li>
                <strong>19.00</strong> Voorgerecht, om 20.00 uur het hoofdgerecht, om 21.15 uur het dessert.
              </li>
              <li>
                <strong>22.00</strong> De koks zijn klaar. Een half uur later gaan vier van de acht mensen
                in de bediening naar huis.
              </li>
              <li>
                <strong>23.00</strong> De laatste gasten gaan weg. Om middernacht is de zaal leeg.
              </li>
            </ul>
            <p>
              Zo ziet u waar u kunt schuiven. Vier mensen die alleen het diner doen, schelen tien uur
              vergeleken met acht mensen van 16.00 tot 24.00 uur. Vermenigvuldig de uren per functie met de
              vanaf-prijzen hieronder en u heeft een ondergrens, zonder btw. Uw eigen tarief kan hoger
              zijn.
            </p>

            <h2>Wat u klaar heeft voordat u aanvraagt</h2>
            <ul>
              <li>Datum, adres en het aantal gasten, ook als het nog een schatting is.</li>
              <li>Wat er wordt geserveerd: gangen, buffet of hapjes.</li>
              <li>De tijd waarop gasten komen, en de tijd waarop de zaal leeg moet zijn.</li>
              <li>Wie de leiding heeft in de zaal en in de keuken.</li>
            </ul>
            <p>
              Is er op de plek geen keuken, lees dan eerst{" "}
              <InlineLink href="/catering-personeel-inhuren">catering op locatie</InlineLink>. Dan is de
              locatie een groter vraagstuk dan het aantal mensen.
            </p>
          </>
        ),
        offers: [
          { name: "Keukenhulp", pricePerHour: site.pricing.keukenhulp },
          { name: "Bediening", pricePerHour: site.pricing.bediening },
          { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
          { name: "Sous chef", pricePerHour: site.pricing.sousChef },
        ],
        faqHeading: "Vragen over de avond zelf",
        faqs: FAQS,
        cta: {
          heading: "Staat de datum vast?",
          body: "Stuur het aantal gasten, het menu en de tijden mee. Heeft u zelf al een team uitgerekend, zet dat er dan bij.",
        },
      }}
    />
  );
}
