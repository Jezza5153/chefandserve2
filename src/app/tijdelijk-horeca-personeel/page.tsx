import type { Metadata } from "next";
import Link from "next/link";
import { Source, SourcesChecked } from "@/components/LegalSource";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "tijdelijk-horeca-personeel";
const TITLE = "Tijdelijk horecapersoneel: spoed en kosten";
const DESCRIPTION =
  "Vanavond iemand nodig? Bel eerst en vul daarna het formulier in. Hier leest u wat u klaarlegt, hoe het verder gaat en wat een dienst kost.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

/** The worked example: hours paid are the hours on the floor without the break. */
const cook = { hours: 6, rate: site.pricing.chefDePartie };
const waiters = { people: 2, hours: 5, rate: site.pricing.bediening };
const cookTotal = cook.hours * cook.rate;
const waitersTotal = waiters.people * waiters.hours * waiters.rate;

const faqs: FAQ[] = [
  {
    q: "Wat kost het als ik een dienst afzeg?",
    a: "Meer dan 48 uur voor het begin kost afzeggen niets. Tussen 48 en 24 uur ervoor betaalt u de helft van het afgesproken tarief voor de geplande uren, en binnen 24 uur het hele bedrag. Dit staat in artikel 6 van onze algemene voorwaarden.",
  },
  {
    q: "Kan ik een bevestigde dienst nog een uur verschuiven?",
    a: "U kunt het vragen, in het klantportaal of per telefoon. Iemand heeft de dienst al aangenomen, dus wij vragen eerst of de nieuwe tijd kan. Tot u van ons hoort, geldt de oude afspraak.",
  },
  {
    q: "Wat doen jullie als er niemand vrij is?",
    a: "Dan zeggen wij dat. Soms kan het wel als u een ander niveau of een later begin goed vindt, dus geef die ruimte meteen aan. Zonder bevestiging van ons is er geen afspraak en betaalt u niets.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/service-chefs.jpg",
        heroEyebrow: "Tijdelijk horecapersoneel",
        title: "Tijdelijk horecapersoneel inhuren, in loondienst",
        breadcrumbLabel: "Tijdelijk horecapersoneel",
        description: DESCRIPTION,
        intro: (
          <p>
            Een kok belt zich ziek om elf uur, en om vijf uur gaan de deuren open. Dan telt vooral hoe
            compleet uw vraag is. Kunt u alles in één gesprek vertellen, dan kunnen wij meteen gaan
            bellen.
          </p>
        ),
        body: (
          <>
            <h2>Zo gaat een spoedaanvraag</h2>
            <ol>
              <li>
                <strong>U belt</strong> naar <a href={`tel:${site.phone}`}>{site.phoneDisplay}</a> en
                vertelt wie u mist en hoe laat.
              </li>
              <li>
                <strong>U vult</strong> <Link href={site.intake.client}>het formulier</Link> in. Dan
                staan adres, tijden en functie zwart op wit en kan er niets verkeerd worden verstaan.
              </li>
              <li>
                <strong>Wij bellen rond</strong> bij mensen die vrij zijn en het werk aankunnen. Lukt
                het niet, dan hoort u dat ook.
              </li>
              <li>
                <strong>U krijgt een schriftelijke bevestiging</strong> met de tijden en het tarief. Pas
                dan is het afgesproken.
              </li>
            </ol>
            <p>
              Een vaste tijd beloven wij hier niet. Hoe snel iemand er is, hangt af van de dag, de
              functie en de plaats. Vraag het aan de telefoon.
            </p>

            <h2>Leg dit klaar voordat u belt</h2>
            <ul>
              <li>De functie, en welk niveau u ook goed vindt als het eerste niet lukt.</li>
              <li>Begintijd, eindtijd en of u een uur kunt schuiven.</li>
              <li>Het aantal gasten, en wie er wel in de keuken of zaal staat.</li>
              <li>Adres, ingang en het mobiele nummer van wie er is.</li>
              <li>Kleding en messen: wat ligt er, wat neemt iemand mee.</li>
            </ul>
            <p>
              Maak intussen een plan zonder invaller. Haal de twee gerechten van de kaart die de meeste
              tijd kosten en zet geen extra tafels bij. Komt er dan toch iemand, dan heeft u lucht.
            </p>

            <h2>Wat kost een dienst? Een voorbeeld</h2>
            <p>
              Een donderdagavond, met onze laagste tarieven. De kok komt van 17.00 tot 23.30 uur en
              heeft een halfuur pauze: zes uur werk. Twee mensen in de bediening werken van 18.00 tot
              23.00 uur.
            </p>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th>Wie</th>
                    <th>Uren en tarief</th>
                    <th>Bedrag</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>1 chef de partie</td>
                    <td>
                      {cook.hours} uur, vanaf €{cook.rate}
                    </td>
                    <td>€{cookTotal}</td>
                  </tr>
                  <tr>
                    <td>{waiters.people} bediening</td>
                    <td>
                      {waiters.people} keer {waiters.hours} uur, vanaf €{waiters.rate}
                    </td>
                    <td>€{waitersTotal}</td>
                  </tr>
                  <tr>
                    <td>
                      <strong>Samen</strong>
                    </td>
                    <td>excl. btw</td>
                    <td>
                      <strong>vanaf €{cookTotal + waitersTotal}</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Het tarief is all-in: loonheffing, premies, vakantiegeld en ziekte zitten erin. Vraag bij
              spoed, nacht, weekend of een feestdag of er een toeslag bij komt, en laat het bedrag in de
              bevestiging zetten.
            </p>
            <p>
              Vergeet de pauze niet in uw planning. Wie meer dan 5,5 uur werkt, heeft recht op minstens
              een halfuur, en bij meer dan 10 uur op drie kwartier. Dat staat in de{" "}
              <Source of="breaks">regels voor pauzes van de Rijksoverheid</Source>. In een cao kan iets
              anders zijn afgesproken.
            </p>
            <SourcesChecked on="2026-12-22" />

            <h2>Een paar weken of een seizoen</h2>
            <p>
              Dan heeft u tijd om te rekenen. Schrijf per week op wie van uw ploeg er niet is en welke
              dagen vol lopen. Misschien mist u dan geen zeven avonden, maar drie. Vraag die in één
              keer aan, met een einddatum. Bij{" "}
              <Link href="/horeca-personeel-inhuren">horecapersoneel inhuren</Link> staat hoe u een
              dienst laat terugkomen.
            </p>

            <h2>Weet u de functie nog niet?</h2>
            <p>
              Voor de keuken staat bij{" "}
              <Link href="/kok-inhuren-amsterdam">kok inhuren in Amsterdam</Link> welk niveau bij welke
              dienst past. Zijn het vooral pannen en borden, kijk dan bij{" "}
              <Link href="/keuken-personeel-inhuren">keukenhulp en afwas</Link>.
            </p>
          </>
        ),
        offers: [
          { name: "Chef de partie", pricePerHour: cook.rate },
          { name: "Bediening", pricePerHour: waiters.rate },
          { name: "Keukenhulp", pricePerHour: site.pricing.keukenhulp },
        ],
        faqHeading: "Vragen over tijdelijk personeel",
        faqs,
        cta: {
          heading: "Haast? Bel eerst.",
          body: "Zo weten wij het meteen. Vul daarna het formulier in, dan staan de tijden en het adres vast. Heeft u nog een paar weken, dan is het formulier genoeg.",
        },
      }}
    />
  );
}
