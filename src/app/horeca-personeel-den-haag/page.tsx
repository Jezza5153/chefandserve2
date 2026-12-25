import type { Metadata } from "next";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "horeca-personeel-den-haag";
const TITLE = "Horeca personeel Den Haag: reis, eindtijd en strand";
const DESCRIPTION =
  "Koks en bediening voor Den Haag en Scheveningen komen uit ons netwerk in de Randstad. Spreek vooraf de eindtijd en de reiskosten af.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const FAQS: FAQ[] = [
  {
    q: "Kan ik ook personeel aanvragen voor Scheveningen of Kijkduin?",
    a: "Ja. Vul bij de aanvraag de plaats in en zet het adres van het paviljoen in de toelichting. Schrijf er ook bij hoe iemand er ’s avonds wegkomt, want dat bepaalt mee wie de dienst kan doen.",
  },
  {
    q: "Betaal ik reiskosten voor personeel in Den Haag?",
    a: "Vraag dat bij uw aanvraag. Onze voorwaarden noemen wat er in het uurtarief zit, en reiskosten staan daar niet bij. Spreek af of u ze betaalt, hoeveel per dienst en of parkeren erbij hoort. Laat het antwoord op papier zetten, dan staat er later niets onverwachts op de factuur.",
  },
  {
    q: "Krijg ik vooraf de namen voor de beveiliging?",
    a: "Ja, de naam staat in ons voorstel en in de mail waarmee de dienst wordt bevestigd. Heeft uw beveiliging meer nodig, zoals een geboortedatum of een kenteken, meld dat dan bij de aanvraag. Dan overleggen wij dat met degene die komt.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/restaurant-interior.jpg",
        heroEyebrow: "Horeca personeel in Den Haag",
        title: "Horeca personeel Den Haag: 100% loondienst",
        breadcrumbLabel: "Horeca personeel Den Haag",
        description: DESCRIPTION,
        intro: (
          <p>
            Wij werken vanuit Amsterdam. Voor een dienst in Den Haag zoeken wij iemand die de reis kan
            en wil maken, heen én terug. Of dat lukt, hangt voor een groot deel af van uw eindtijd.
            Begin daar dus mee.
          </p>
        ),
        body: (
          <>
            <h2>De eindtijd bepaalt wie er kan komen</h2>
            <p>
              Geef de tijd door waarop iemand echt weg kan: na het afruimen, niet na het dessert. Een
              diner dat om 23.00 uur klaar is, loopt met opruimen zo door tot middernacht. Wie met de
              auto komt, redt dat. Wie met de trein komt, moet weten of er nog een gaat.
            </p>
            <p>
              Die is er vaak: volgens{" "}
              <InlineLink href="https://www.ns.nl/en/travel/trains/night-trains-in-the-netherlands">
                de NS
              </InlineLink>{" "}
              rijdt er elke nacht ongeveer eens per uur een trein van Rotterdam via Den Haag HS en Leiden
              naar Schiphol, Amsterdam en Utrecht. Van Scheveningen naar Den Haag HS is het dan nog een
              stuk. Kijk de tijden na voor uw datum. Kunt u een taxi regelen of iemand eerder laten gaan,
              zet dat dan in de aanvraag.
            </p>

            <h2>Strandpaviljoen: beslis twee dagen van tevoren</h2>
            <p>
              Aan het strand weet u pas laat hoe druk het wordt. Wacht daar niet op met aanvragen.
              Begint de dienst op zaterdag om 12.00 uur, kijk dan donderdagochtend naar het weer. Vóór
              12.00 uur kunt u nog gratis afzeggen. Daarna kost het de helft van de geplande uren, en
              vanaf vrijdag 12.00 uur alles.
            </p>

            <h2>Ontvangst of diner achter een poort</h2>
            <p>
              Bij een ambassade, een ministerie of een ambtswoning komt niemand zomaar binnen. Geef bij
              uw aanvraag door:
            </p>
            <ul>
              <li>of namen vooraf moeten worden aangemeld, en vóór welke dag;</li>
              <li>of iemand zich aan de deur moet legitimeren;</li>
              <li>welke taal de gasten spreken;</li>
              <li>welke kleding u verwacht, tot en met de schoenen;</li>
              <li>of telefoons de zaal in mogen.</li>
            </ul>
            <p>
              Hoort iemand dat pas bij de poort, dan staat uw ontvangst stil. Moet het team ook nog een
              hele avond worden ingedeeld, kijk dan bij{" "}
              <InlineLink href="/evenement-personeel-inhuren">personeel voor een evenement</InlineLink>.
            </p>
          </>
        ),
        offers: [
          { name: "Bediening", pricePerHour: site.pricing.bediening },
          { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
        ],
        faqHeading: "Vragen over werken in Den Haag",
        faqs: FAQS,
        cta: {
          heading: "Iemand nodig in Den Haag?",
          body: "Zet het adres, de echte eindtijd en de parkeermogelijkheid in de toelichting. Daarmee vragen wij gericht wie de reis wil maken.",
        },
      }}
    />
  );
}
