import type { Metadata } from "next";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "horeca-personeel-inhuren";
const TITLE = "Horeca personeel inhuren: 100% loondienst, Amsterdam";
const DESCRIPTION =
  "Kok, keukenhulp of bediening nodig? Kies hier op functie, moment of soort zaak, en lees hoe het gaat van aanvraag tot getekende uren.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const FAQS: FAQ[] = [
  {
    q: "Moet ik een account hebben om personeel aan te vragen?",
    a: "Nee. Het aanvraagformulier op deze site is voor iedereen open. U vult uw naam, bedrijf, e-mailadres, telefoonnummer en de functie in; de rest mag u later doorgeven. Wordt u klant, dan kunnen wij u uitnodigen voor het klantportaal.",
  },
  {
    q: "Zit ik ergens aan vast als ik het formulier verstuur?",
    a: "Nee. Met het formulier stelt u een vraag. Er is pas een overeenkomst als wij de opdracht schriftelijk hebben bevestigd. Dat staat in artikel 4 van onze algemene voorwaarden.",
  },
  {
    q: "Kan ik koks en bediening in één aanvraag vragen?",
    a: "Op het formulier kiest u één functie, of ‘Anders’ als die er niet bij staat. Heeft u er meer nodig, kies dan de functie waar het meeste haast bij is en zet de andere in de toelichting, met aantal en tijden. In het klantportaal doet u per functie een aanvraag. Dan heeft elke functie een eigen dienst met eigen tijden en eigen uren.",
  },
  {
    q: "Hoe vraag ik elke week dezelfde dienst aan?",
    a: "Vink in het klantportaal ‘Wekelijks herhalen’ aan. U kiest elke week of om de week, en tot welke datum. Zo maakt u in één keer hooguit twaalf aanvragen, voor elke datum één. Verandert er later één, dan blijven de andere staan.",
  },
  {
    q: "Wat doe ik als de ingevulde uren niet kloppen?",
    a: "Kies ‘Niet akkoord’ en schrijf erbij wat er anders was, bijvoorbeeld dat er een half uur later is begonnen. De uren gaan terug naar degene die ze invulde en komen daarna opnieuw bij u. Wacht er niet te lang mee: zonder bezwaar binnen vijf werkdagen gelden de uren volgens onze voorwaarden als akkoord.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/service-chefs.jpg",
        heroEyebrow: "Horeca personeel",
        title: "Horeca personeel inhuren in Amsterdam: compleet team in loondienst",
        breadcrumbLabel: "Horeca personeel inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            U huurt per functie in: een kok, een keukenhulp of iemand voor de bediening, op een
            datum en voor een aantal mensen. Wij zoeken wie daarbij past en leggen de afspraak
            schriftelijk vast. Weet u al wie u zoekt, ga dan hieronder naar de juiste pagina. Is dit
            uw eerste aanvraag, lees dan ook de stappen.
          </p>
        ),
        body: (
          <>
            <h2>Welke pagina past bij uw vraag?</h2>
            <h3>U weet welke functie u mist</h3>
            <ul>
              <li>
                Een kok die een partij of de hele keuken draait:{" "}
                <InlineLink href="/chef-inhuren">chef inhuren</InlineLink> of, in de stad,{" "}
                <InlineLink href="/kok-inhuren-amsterdam">kok inhuren in Amsterdam</InlineLink>.
              </li>
              <li>
                Een keukenhulp, een commis of een paar keukenfuncties tegelijk:{" "}
                <InlineLink href="/keuken-personeel-inhuren">keukenpersoneel inhuren</InlineLink>.
              </li>
              <li>
                Een runner, iemand voor een wijk of iemand bij de deur:{" "}
                <InlineLink href="/bediening-inhuren">bediening inhuren</InlineLink>.
              </li>
            </ul>
            <h3>U weet waarom u iemand mist</h3>
            <ul>
              <li>
                Iemand is ziek, of het is een paar weken druk:{" "}
                <InlineLink href="/tijdelijk-horeca-personeel">tijdelijk horecapersoneel</InlineLink>.
              </li>
              <li>
                Eén feest of diner met een vaste datum en een gastenlijst:{" "}
                <InlineLink href="/evenement-personeel-inhuren">personeel voor een evenement</InlineLink>.
              </li>
              <li>
                De plek komt elke week terug en u zoekt iemand die blijft:{" "}
                <InlineLink href="/hospitality-recruitment">iemand in vaste dienst</InlineLink>.
              </li>
              <li>
                U twijfelt tussen een zelfstandige en iemand in loondienst: lees over de{" "}
                <InlineLink href="/horeca-freelancer">horeca freelancer</InlineLink> en over{" "}
                <InlineLink href="/payroll-chef-inhuren">payroll</InlineLink>.
              </li>
            </ul>
            <h3>U zoekt op soort zaak of plaats</h3>
            <ul>
              <li>
                <InlineLink href="/hotel-personeel-inhuren">Hotel</InlineLink>, met ontbijt, banqueting
                en roomservice naast elkaar. Alleen voor de keuken:{" "}
                <InlineLink href="/chef-inhuren-hotel-amsterdam">chef voor uw hotel</InlineLink>.
              </li>
              <li>
                <InlineLink href="/restaurant-personeel-inhuren">Restaurant</InlineLink>, met lunch,
                diner en een terras.
              </li>
              <li>
                <InlineLink href="/catering-personeel-inhuren">Catering</InlineLink>, op plekken waar
                geen keuken staat.
              </li>
              <li>
                Een zaak in <InlineLink href="/horeca-personeel-den-haag">Den Haag</InlineLink> of{" "}
                <InlineLink href="/horeca-personeel-rotterdam">Rotterdam</InlineLink>: daar telt de reis
                mee.
              </li>
            </ul>

            <h2>Van aanvraag tot getekende uren</h2>
            <ol>
              <li>
                <strong>U vraagt aan.</strong> Op het formulier kiest u de functie. Datum, aantal mensen
                en soort horeca zet u erbij als u ze weet. Bent u al klant, dan vraagt u aan in het
                klantportaal.
              </li>
              <li>
                <strong>Wij zoeken.</strong> In het portaal ziet u hoe het met uw aanvraag staat.
                Zolang wij er nog geen dienst van hebben gemaakt, trekt u hem zelf weer in.
              </li>
              <li>
                <strong>U ziet wie wij voorstellen.</strong> U krijgt een mail met de naam, het
                functieniveau en de ervaring. In het portaal leest u ook waarom deze persoon bij uw
                dienst past. Goedkeuren hoeft niet. Heeft u een opmerking, stuur die dan mee voordat de
                dienst vaststaat.
              </li>
              <li>
                <strong>De dienst staat vast.</strong> U krijgt een mail met de naam, de functie en het
                tijdstip. In het portaal ziet u per week wie wanneer komt. U kunt de diensten ook in uw
                eigen agenda laten verschijnen.
              </li>
              <li>
                <strong>Er verandert iets.</strong> Tot de dienst begint, vraagt u in het portaal een
                andere tijd, een ander aantal mensen of een annulering aan. Er is dan al iemand
                ingepland, dus wij overleggen eerst. Het antwoord krijgt u per mail. Zegt u op het
                laatst af, dan betaalt u een deel of alle uren. De termijnen staan in de{" "}
                <InlineLink href="/algemene-voorwaarden">algemene voorwaarden</InlineLink>.
              </li>
              <li>
                <strong>U tekent de uren.</strong> Wie bij u werkte, vult begin, einde en pauze in. U
                krijgt een mail, kijkt de uren na en kiest ‘Akkoord’ of ‘Niet akkoord’. Daarna
                controleren wij ze en gaan ze naar de factuur. Die vindt u ook in het portaal.
              </li>
            </ol>
            <p>
              De prijzen hieronder zijn de laagste uurprijzen per functie. Wat u voor uw dienst betaalt,
              leggen wij per opdracht schriftelijk vast.
            </p>
          </>
        ),
        offers: [
          { name: "Keukenhulp", pricePerHour: site.pricing.keukenhulp },
          { name: "Bediening", pricePerHour: site.pricing.bediening },
          { name: "Commis", pricePerHour: site.pricing.commis },
          { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
          { name: "Sous chef", pricePerHour: site.pricing.sousChef },
          { name: "Chef de cuisine", pricePerHour: site.pricing.chefDeCuisine },
        ],
        faqHeading: "Vragen over aanvragen en uren",
        faqs: FAQS,
        cta: {
          heading: "Weet u wie u mist?",
          body: "Begin met de functie en de datum. Tijden, aantal en bijzonderheden mag u later aanvullen.",
        },
      }}
    />
  );
}
