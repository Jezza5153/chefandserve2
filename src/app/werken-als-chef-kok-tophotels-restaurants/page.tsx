import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero } from "@/components/PageHero";
import type { FAQ } from "@/lib/faqs";
import {
  breadcrumbNode,
  buildGraph,
  faqPageNode,
  webpageNode,
} from "@/lib/schema";
import { site } from "@/lib/site";

const SLUG = "werken-als-chef-kok-tophotels-restaurants";
const TITLE = "Werken als kok in een hotel: je eerste dienst";
const DESCRIPTION =
  "Ontbijt, à la carte, banqueting of roomservice: wat een hotelkeuken van je verwacht, wat je meeneemt en wat je in het eerste kwartier vraagt.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const FAQS: FAQ[] = [
  {
    q: "Moet ik mijn eigen messen meenemen?",
    a: "Dat verschilt per zaak. Kijk in het voorstel wat je zelf moet meenemen. Staat er niets, neem dan in elk geval je koksmes en je schilmesje mee, scherp en veilig ingepakt.",
  },
  {
    q: "Is mijn rijbewijs genoeg om me te legitimeren?",
    a: "Voor je eerste dienst niet. De zaak moet dan je originele paspoort of identiteitskaart bekijken, en een rijbewijs telt daarvoor niet. Een foto op je telefoon ook niet.",
  },
  {
    q: "Heb ik recht op pauze tijdens een dienst?",
    a: "In loondienst wel. Werk je langer dan 5,5 uur, dan heb je minstens een half uur pauze, of twee keer een kwartier. Bij meer dan 10 uur is het drie kwartier. Spreek bij binnenkomst af hoe laat, anders schiet hij er op een drukke avond bij in.",
  },
  {
    q: "Mag ik diensten draaien naast een andere baan?",
    a: "Dat kan, maar in loondienst tellen al je uren bij elkaar. Je mag hooguit 12 uur per dienst en 60 uur per week werken, en over 16 weken gemiddeld 48 uur per week. Tussen twee werkdagen hoort 11 uur rust te zitten. Vertel ons dus hoeveel je elders werkt.",
  },
  {
    q: "Moet ik Engels spreken om in een hotel te werken?",
    a: "Niet overal. Vraagt een keuken om een bepaalde taal, dan staat dat in het voorstel. In elk geval moet je begrijpen wat er wordt geroepen en wat er op een allergenenlijst staat.",
  },
];

const linkStyle = "text-burgundy underline underline-offset-4";

export default function Page() {
  const url = `${site.url}/${SLUG}`;
  const pageGraph = buildGraph(
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Werken als chef-kok", url },
    ]),
    faqPageNode({ url, faqs: FAQS }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Werken als chef-kok"
        title="Je eerste dienst in een hotelkeuken"
        intro={
          <p>
            In een hotel kook je de kaart van een ander, voor gasten die je niet ziet, met
            collega&apos;s die je nog niet kent. Dat gaat goed als je op tijd bent, vragen
            stelt en netjes werkt. Dit is wat je vooraf kunt regelen.
          </p>
        }
        image="/images/catering-event.jpg"
        imageAlt="Kok vult een spuitzak in een professionele keuken"
        size="compact"
      >
        <IntakeButton to="chef" light />
      </PageHero>

      <section className="bg-white py-20 md:py-24">
        <div className="prose-cs mx-auto px-4">
          <h2 className="!mt-0">Eén hotel, vier soorten werk</h2>
          <p>
            Een restaurant heeft meestal één keuken en één kaart. Een hotel draait van de vroege
            ochtend tot de late avond, en elk moment vraagt iets anders van je.
          </p>
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th scope="col">Waar</th>
                  <th scope="col">Wat je doet</th>
                  <th scope="col">Past bij je als</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Ontbijt</td>
                  <td>Vroeg beginnen, eieren op bestelling, buffet bijvullen</td>
                  <td>je om zes uur al wakker bent en een rij je niet gek maakt</td>
                </tr>
                <tr>
                  <td>À la carte</td>
                  <td>Een partij draaien op andermans kaart</td>
                  <td>je een bord na één keer zien kunt namaken</td>
                </tr>
                <tr>
                  <td>Banqueting</td>
                  <td>Honderden dezelfde borden, allemaal op één tijdstip</td>
                  <td>je graag telt, plant en vooruitwerkt</td>
                </tr>
                <tr>
                  <td>Roomservice</td>
                  <td>Losse bestellingen door elkaar, vaak in je eentje</td>
                  <td>je zelf overzicht houdt</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>
            Weet je al wat je liever wel of niet doet? Geef het aan in het portaal. Onder
            Beschikbaarheid staan je voorkeuren.
          </p>

          <h2>Wat er van je wordt verwacht</h2>
          <ul>
            <li>
              <strong>Je volgt hun recept.</strong> Ook als jij het thuis anders doet. Een vaste
              gast krijgt morgen hetzelfde bord van iemand anders.
            </li>
            <li>
              <strong>Je gokt nooit over allergenen.</strong> Een zaak moet van 14 allergenen
              kunnen zeggen of ze in een gerecht zitten. Weet je het niet, dan vraag je het na.
            </li>
            <li>
              <strong>Je let op temperatuur.</strong> Koud eten bewaar je op hooguit 7 graden,
              warm eten op minstens 60. Wat je terugkoelt, is binnen vijf uur onder de 7
              graden.
            </li>
            <li>
              <strong>Je schrijft op wat je wegzet.</strong> Wat het is en van welke dag. De
              ochtendploeg kan je niets meer vragen.
            </li>
          </ul>

          <h2>De dag ervoor</h2>
          <ul>
            <li>Lees het voorstel nog een keer: tijd, kleding, wat je meeneemt.</li>
            <li>Zoek de personeelsingang op. Bij een hotel is dat zelden de voordeur.</li>
            <li>Leg je paspoort of identiteitskaart bij je schoenen.</li>
            <li>Zet het nummer van je contactpersoon in je telefoon.</li>
          </ul>

          <h2>Het eerste kwartier</h2>
          <p>Vraag dit voordat je je mes pakt:</p>
          <ol>
            <li>Bij wie meld ik me als er iets is?</li>
            <li>Welke gerechten zijn van mij, en is er een foto van het bord?</li>
            <li>Waar hangt de allergenenlijst?</li>
            <li>Wat is al voorbereid en waar staat het?</li>
            <li>Waar zijn de nooduitgang, de blusdeken en de verbanddoos?</li>
            <li>Hoe laat heb ik pauze?</li>
          </ol>

          <h2>Voor je naar huis gaat</h2>
          <p>
            Maak je partij schoon en zeg tegen de volgende wat er op is. Vraag of ze je nog eens
            willen zien en wat er beter kon. Schrijf je begintijd, je eindtijd en je pauze op. Die
            heb je straks nodig voor je uren in het portaal.
          </p>

          <h2>En het loon?</h2>
          <p>
            Dat hangt af van je niveau en je ervaring: salaris in overleg. We bespreken je
            uurloon in het eerste gesprek. Hoe het verder gaat, van papieren tot uitbetaling,
            staat bij <Link href="/work-with-us">werken bij Chef &amp; Serve</Link>.
          </p>
        </div>
      </section>

      <section className="bg-bg-gray py-12 md:py-20">
        <div className="mx-auto max-w-3xl px-4">
          <FAQAccordion faqs={FAQS} heading="Vragen over je eerste dienst" />
          <p className="text-sm text-ink-700">
            Bronnen:{" "}
            <a
              href="https://www.nvwa.nl/onderwerpen/voedselveiligheid/voedselveilig-werken-in-horeca-ambacht-en-retail/hoe-werk-ik-veilig/allergenen"
              className={linkStyle}
            >
              NVWA over allergenen
            </a>{" "}
            en{" "}
            <a
              href="https://www.nvwa.nl/onderwerpen/voedselveilig-werken-in-horeca-ambacht-en-retail/hoe-werk-ik-veilig/schoon-en-veilig"
              className={linkStyle}
            >
              temperaturen
            </a>
            , Rijksoverheid over{" "}
            <a
              href="https://www.rijksoverheid.nl/onderwerpen/werktijden/vraag-en-antwoord/wettelijke-regels-pauzes-tijdens-werk"
              className={linkStyle}
            >
              pauzes
            </a>{" "}
            en{" "}
            <a
              href="https://www.rijksoverheid.nl/onderwerpen/werktijden/vraag-en-antwoord/wettelijke-regels-werktijden-en-rusttijden"
              className={linkStyle}
            >
              werktijden
            </a>
            , en{" "}
            <a
              href="https://ondernemersplein.overheid.nl/wetten-en-regels/identiteitsbewijs-controleren-en-bewaren/"
              className={linkStyle}
            >
              Ondernemersplein over het identiteitsbewijs
            </a>
            . Gelezen op 22 december 2026.
          </p>
        </div>
      </section>

      <ClosingCTA to="chef" />
    </>
  );
}
