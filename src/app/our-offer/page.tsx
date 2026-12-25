import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero, SectionLabel } from "@/components/PageHero";
import { TrustBanner } from "@/components/TrustBanner";
import type { FAQ } from "@/lib/faqs";
import { formatEuro } from "@/lib/hours-labels";
import {
  breadcrumbNode,
  buildGraph,
  faqPageNode,
  webpageNode,
} from "@/lib/schema";
import { site, navigation } from "@/lib/site";

const SLUG = "our-offer";
const TITLE = "Koks en bediening inhuren: aanbod en prijs";
const DESCRIPTION =
  "Welke koks en bediening u kunt inhuren, wat ze per uur kosten en wat er niet in het tarief zit. Met een voorbeeld: één dienst, vier uitkomsten.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const pricing = [
  { role: "Keukenhulp", does: "Afwas, schoonmaak, snijwerk", price: site.pricing.keukenhulp },
  { role: "Bediening", does: "Een eigen wijk in de zaal", price: site.pricing.bediening },
  { role: "Commis", does: "Werkt mee op een partij, onder een andere kok", price: site.pricing.commis },
  { role: "Chef de partie", does: "Draait een partij zelfstandig", price: site.pricing.chefDePartie },
  { role: "Sous chef", does: "Stuurt de dienst aan als de chef er niet is", price: site.pricing.sousChef },
  { role: "Chef de cuisine", does: "Leidt de keuken: menu, bestellingen, team", price: site.pricing.chefDeCuisine },
] as const;

/** Our own general terms, articles 5, 8, 9 and 11. */
const included = [
  "Het loon van wie bij u werkt",
  "Loonheffing en sociale lasten",
  "Vakantiegeld",
  "Het risico dat iemand ziek wordt",
];
const excluded = [
  "Btw. Die komt erbij.",
  "Reiskosten. Vraag bij uw aanvraag of die erbij komen, en of er voor een avond, weekend of feestdag een ander tarief geldt.",
  "Werkkleding die bij uw zaak hoort. Die legt u klaar.",
  "De belofte dat er bij ziekte altijd iemand anders komt. Wij zoeken, maar het lukt niet altijd.",
  "Iemand overnemen in vaste dienst. Vraag dat eerst aan ons. Binnen twaalf maanden na de eerste plaatsing betaalt u een vergoeding, zie artikel 11 van onze voorwaarden.",
];

const HOURS = 5.5;
const amount = (share: number) => formatEuro(Math.round(site.pricing.chefDePartie * HOURS * share * 100));
/** One shift, four ways it can go. Our own general terms, articles 5, 6 and 9. */
const outcomes = [
  { t: "Het gaat zoals gepland", b: `U betaalt ${HOURS.toLocaleString("nl-NL")} uur.`, a: amount(1) },
  {
    t: "U zegt af",
    b: "Meer dan 48 uur van tevoren kost het niets. Tussen 48 en 24 uur betaalt u de helft, daarna alle geplande uren.",
    a: `niets, ${amount(0.5)} of ${amount(1)}`,
  },
  {
    t: "Het is rustig en de kok gaat om 21.00 uur naar huis",
    b: "U betaalt de gewerkte uren: 3,5 uur, met dezelfde pauze.",
    a: amount(3.5 / HOURS),
  },
  {
    t: "De kok is ziek en er is geen ander",
    b: "Uren die niemand werkt, betaalt u niet.",
    a: "niets",
  },
];

const FAQS: FAQ[] = [
  {
    q: "Is het vanaf-tarief ook wat ik ga betalen?",
    a: "Niet per se. Het is het laagste bedrag per uur voor die functie. Het tarief voor uw dienst spreken wij vooraf af en leggen wij schriftelijk vast, zodat u het weet voordat er iemand begint.",
  },
  {
    q: "Betaal ik de pauze van een ingehuurde kok?",
    a: "Nee. De medewerker vult begin, einde en pauze in en de pauze gaat van het totaal af. Plan hem wel in: bij meer dan 5,5 uur werk is minstens een half uur pauze verplicht, of twee keer een kwartier.",
  },
  {
    q: "Hoe vaak krijg ik een factuur?",
    a: "Per week of per maand, over de uren die echt zijn gewerkt. U betaalt binnen 14 dagen na de factuurdatum, tenzij wij schriftelijk iets anders afspreken.",
  },
  {
    q: "Kan ik ook een patissier, een host of een executive chef aanvragen?",
    a: "Ja. In de tabel staan alleen de functies met een vaste laagste prijs. Kies in het formulier ‘Anders’ en zet de functie in de toelichting; voor een keukenhulp doet u dat ook. U hoort vooraf wat het kost.",
  },
];

export default function Page() {
  const url = `${site.url}/${SLUG}`;
  const pageGraph = buildGraph(
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Ons aanbod", url },
    ]),
    faqPageNode({ url, faqs: FAQS }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Ons aanbod"
        title="Wie u kunt inhuren en wat het kost"
        intro={
          <p>
            Zes functies met een vaste laagste prijs per uur. Hieronder ziet u wat
            iemand in die functie doet, wat er in het tarief zit en wat niet, en
            wat u betaalt als een dienst anders loopt dan gepland.
          </p>
        }
        image="/images/service-chefs.jpg"
        imageAlt="Twee koks overleggen aan het werkblad"
      >
        <IntakeButton light />
      </PageHero>

      {/* Trust banner */}
      <section className="bg-white py-12">
        <div className="mx-auto max-w-container px-4">
          <TrustBanner />
        </div>
      </section>

      {/* Pricing */}
      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-12 text-center">
            <SectionLabel>Functies en tarieven</SectionLabel>
            <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
              Wat kost een kok of iemand voor de bediening?
            </h2>
            <p className="mx-auto mt-6 max-w-2xl text-ink-700">
              Laagste prijzen per uur, excl. btw.
            </p>
          </div>

          <div className="mx-auto max-w-3xl overflow-hidden rounded border border-gray-200 bg-white">
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-200">
                  <th scope="col" className="px-4 py-4 text-left font-ui text-xs uppercase tracking-[0.18em] text-burgundy md:px-6">
                    Functie
                  </th>
                  <th scope="col" className="px-4 py-4 text-right font-ui text-xs uppercase tracking-[0.18em] text-burgundy md:px-6">
                    Vanaf
                  </th>
                </tr>
              </thead>
              <tbody>
                {pricing.map((p, i) => (
                  <tr
                    key={p.role}
                    className={i < pricing.length - 1 ? "border-b border-gray-100" : ""}
                  >
                    <td className="px-4 py-4 md:px-6">
                      <span className="block font-serif text-lg text-ink-900">{p.role}</span>
                      <span className="block text-sm text-ink-700">{p.does}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 text-right font-serif text-lg text-burgundy md:px-6">
                      €{p.price}/uur
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* In the rate, and not in the rate */}
      <section className="bg-white py-20 md:py-28">
        <div className="mx-auto grid max-w-container gap-12 px-4 md:grid-cols-2 lg:gap-20">
          <div>
            <h2 className="font-serif text-3xl text-ink-900 md:text-4xl">Dit zit in het tarief</h2>
            <ul className="mt-6 list-disc space-y-3 pl-5 text-ink-700 marker:text-burgundy">
              {included.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="font-serif text-3xl text-ink-900 md:text-4xl">Dit zit er niet in</h2>
            <ul className="mt-6 list-disc space-y-3 pl-5 text-ink-700 marker:text-burgundy">
              {excluded.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* One shift, four outcomes */}
      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mx-auto mb-12 max-w-3xl">
            <SectionLabel>Rekenvoorbeeld</SectionLabel>
            <h2 className="mt-3 font-serif text-3xl text-ink-900 md:text-5xl">
              Eén dienst, vier uitkomsten
            </h2>
            <p className="mt-6 text-ink-700">
              U vraagt een chef de partie van 17.00 tot 23.00 uur, met een half uur
              pauze. Stel dat het laagste tarief geldt: €{site.pricing.chefDePartie}{" "}
              per uur, excl. btw. Dit betaalt u dan, ook excl. btw.
            </p>
          </div>
          <dl className="mx-auto max-w-3xl divide-y divide-gray-200 rounded border border-gray-200 bg-white">
            {outcomes.map((o) => (
              <div key={o.t} className="gap-6 px-5 py-5 md:flex md:items-baseline md:justify-between md:px-6">
                <dt className="md:w-2/3">
                  <span className="block font-serif text-lg text-ink-900">{o.t}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-ink-700">{o.b}</span>
                </dt>
                <dd className="mt-2 font-serif text-lg text-burgundy md:mt-0 md:text-right">{o.a}</dd>
              </div>
            ))}
          </dl>
          <p className="mx-auto mt-6 max-w-3xl text-sm text-ink-700">
            De regels voor afzeggen, uren en ziekte staan in onze{" "}
            <Link href="/algemene-voorwaarden" className="text-burgundy underline underline-offset-4">
              algemene voorwaarden
            </Link>
            .
          </p>
        </div>
      </section>

      {/* Service grid */}
      <section className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-12 text-center">
            <SectionLabel>Diensten</SectionLabel>
            <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
              Meer over uw functie of soort zaak
            </h2>
          </div>

          <ul className="mx-auto grid max-w-4xl gap-y-6 gap-x-12 text-center md:grid-cols-3">
            {navigation.services.map((s) => (
              <li key={s.href}>
                <Link
                  href={s.href}
                  className="group inline-block font-serif text-lg leading-snug text-ink-900 transition-colors hover:text-burgundy md:text-xl"
                >
                  {s.label}
                  <span className="ml-2 text-burgundy transition-transform group-hover:translate-x-1">
                    →
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto max-w-3xl px-4">
          <FAQAccordion faqs={FAQS} heading="Vragen over tarief en factuur" />
          <p className="text-sm text-ink-700">
            De regel over pauzes komt van{" "}
            <a
              href="https://www.rijksoverheid.nl/onderwerpen/werktijden/vraag-en-antwoord/wettelijke-regels-pauzes-tijdens-werk"
              className="text-burgundy underline underline-offset-4"
            >
              Rijksoverheid
            </a>
            , gelezen op 22 december 2026.
          </p>
        </div>
      </section>

      <ClosingCTA
        heading="Weet u welke functie u mist?"
        body="Zet begin- en eindtijd in uw aanvraag, dan weten wij om hoeveel uur het gaat. Liever eerst een prijs horen? Mail of bel."
      />
    </>
  );
}
