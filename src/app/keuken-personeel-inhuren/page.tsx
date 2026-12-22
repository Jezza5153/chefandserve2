import type { Metadata } from "next";
import Link from "next/link";
import { Source, SourcesChecked } from "@/components/LegalSource";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "keuken-personeel-inhuren";
const TITLE = "Keukenhulp inhuren: afwas en voorbereiding";
const DESCRIPTION =
  "Een keukenhulp wast af, schilt en snijdt, en houdt de vloer schoon. Zo kunnen uw koks koken. Lees wat u wel en niet kunt vragen.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const { chefDePartie, keukenhulp } = site.pricing;
const HOURS_AT_THE_SINK = 2;

const faqs: FAQ[] = [
  {
    q: "Kan ik alleen iemand voor de afwas inhuren?",
    a: `Ja. Dat valt onder keukenhulp, met een tarief vanaf €${keukenhulp} per uur, excl. btw. Schrijf erbij hoeveel gasten u verwacht en of er een doorschuifmachine staat of een voorlader, dan weten wij hoe zwaar de dienst is.`,
  },
  {
    q: "Mag een keukenhulp ook koken?",
    a: "Schillen, snijden, wegen en portioneren kan, als iemand het een keer voordoet. Gerechten afmaken en zelf een post draaien is werk voor een kok. Vraag dan een commis, die daarvoor is opgeleid of het vak leert.",
  },
  {
    q: "Moet een keukenhulp Nederlands spreken?",
    a: "Dat bepaalt u, en u zet het in uw aanvraag. Voor het werk zelf helpen een korte lijst en foto's bij de spoelplek van waar alles hoort. De uitleg over heet water, messen en schoonmaakmiddelen moet iemand wel echt begrijpen, dus geef die in een taal die hij kent.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/service-werving.jpg",
        heroEyebrow: "Keukenpersoneel",
        title: "Keukenpersoneel inhuren in Amsterdam, volledig in loondienst",
        breadcrumbLabel: "Keukenpersoneel inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            Staat uw kok om negen uur zelf aan de spoelbak, dan mist u geen kok maar een keukenhulp.
            Deze pagina gaat over het werk rond het koken: voorbereiden, afwassen en schoonmaken.
          </p>
        ),
        body: (
          <>
            <h2>Wat een keukenhulp doet</h2>
            <h3>Voorbereiden</h3>
            <p>
              Groente wassen en schillen, uien snijden, brood portioneren, leveringen uitpakken en van
              een datum voorzien. Geef een lijst met hoeveelheden: “10 kilo uien in halve ringen”
              werkt beter dan “begin maar met de uien”.
            </p>
            <h3>Afwassen</h3>
            <p>
              Borden, glazen en pannen, en zorgen dat schoon servies terug is voordat de pas erom
              vraagt. Bij een diner in gangen loopt het hier het eerst vast. 80 gasten en drie gangen
              zijn 240 borden. Heeft u er 160, dan moeten er tijdens het diner 80 worden afgewassen,
              gedroogd en teruggebracht.
            </p>
            <h3>Schoonmaken</h3>
            <p>
              De vloer tijdens de dienst droog houden, afval wegbrengen, en na afloop de werkbanken en
              de spoelplek schoon achterlaten.
            </p>

            <h2>Wat het scheelt</h2>
            <p>
              Een chef de partie kost vanaf €{chefDePartie} per uur en een keukenhulp vanaf €
              {keukenhulp}, excl. btw. Staat uw ingehuurde kok twee uur per avond af te wassen, dan
              betaalt u daar €{chefDePartie * HOURS_AT_THE_SINK} voor in plaats van €
              {keukenhulp * HOURS_AT_THE_SINK}. En in die twee uur kookt er niemand op zijn post.
            </p>

            <h2>De eerste tien minuten</h2>
            <p>
              Een keukenhulp werkt met heet water, schoonmaakmiddelen en een natte vloer, vaak in een
              keuken die hij niet kent. Vóór het begin vertelt u welk werk het is, welke risico&apos;s
              erbij horen en wat u daartegen doet. Als inlener bent u dat verplicht. Het bureau krijgt
              van u vooraf het deel van uw risico-inventarisatie dat over dit werk gaat. Zie de{" "}
              <Source of="safeWork">uitleg van de Arbeidsinspectie</Source>.
            </p>
            <p>Loop in elk geval langs:</p>
            <ul>
              <li>de vaatwasser: wat heet is, en wat hij nooit met blote handen bijvult;</li>
              <li>de schoonmaakmiddelen: waar ze staan en welke nooit samen gaan;</li>
              <li>de messen en de snijmachine: wie eraan mag, en na welke uitleg;</li>
              <li>de vloer, de brandblusser, de verbanddoos en de nooduitgang.</li>
            </ul>
            <SourcesChecked on="2026-12-22" />

            <h2>Zo vraagt u een keukenhulp aan</h2>
            <p>
              Ziet u keukenhulp niet staan in het lijstje van het formulier, kies dan “Anders / weet ik
              nog niet” en schrijf het in de toelichting. Noem de tijden, het werk en het aantal
              gasten. Heeft u ook iemand nodig die een post draait? Dan helpt het overzicht{" "}
              <Link href="/kok-inhuren-amsterdam">welke kok bij welke dienst past</Link>. Moet het
              vandaag nog, lees dan{" "}
              <Link href="/tijdelijk-horeca-personeel">hoe een spoedaanvraag gaat</Link>.
            </p>
          </>
        ),
        offers: [
          { name: "Keukenhulp", pricePerHour: keukenhulp },
          { name: "Commis de cuisine", pricePerHour: site.pricing.commis },
        ],
        faqHeading: "Vragen over een keukenhulp",
        faqs,
        cta: {
          heading: "Hulp nodig in de keuken?",
          body: "Schrijf in het formulier of het om afwas, voorbereiding of allebei gaat, met de tijden en het aantal gasten. Mailen of bellen kan ook.",
        },
      }}
    />
  );
}
