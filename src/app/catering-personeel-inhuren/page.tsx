import type { Metadata } from "next";
import { Source } from "@/components/LegalSource";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "catering-personeel-inhuren";
const TITLE = "Catering personeel inhuren voor werk op locatie";
const DESCRIPTION =
  "Koks en bediening voor catering op locatie. Met een lijst voor plekken zonder keuken: stroom, water, koeling, laden en afwas.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

/** Allergens at a buffet: khn.nl, linked below. */
const FAQS: FAQ[] = [
  {
    q: "Moet er bij een buffet op locatie een allergenenlijst liggen?",
    a: "Een lijst mag, kaartjes bij de schalen mogen ook. Van elk gerecht moet een gast vooraf kunnen weten of een van de 14 wettelijke allergenen erin is gebruikt, ook als uw opdrachtgever geen allergieën heeft doorgegeven. Laat u de bediening het vertellen, zet dan een bordje neer en geef het team de gegevens per gerecht op papier of op een scherm.",
  },
  {
    q: "Levert Chef & Serve ook ovens, koelwagens of servies?",
    a: "Nee, wij leveren mensen. Materiaal huurt u zelf of via uw locatie. Geef ons wel door wat er staat, want een kok die op een combisteamer rekent en twee kookplaten aantreft, moet zijn planning omgooien.",
  },
  {
    q: "Begint de dienst bij het laden of pas op locatie?",
    a: "De dienst begint waar het werk begint. Laat u iemand eerst in uw productiekeuken laden, dan is dat het begin en vult die persoon die tijd in. Zet daarom het juiste beginadres in de aanvraag. Moet iemand rijden, meld dat dan ook en vraag wie een rijbewijs heeft.",
  },
  {
    q: "Kan ik mensen vastleggen voor een klus die nog niet zeker is?",
    a: "Ja, vraag ze aan en zeg erbij dat de opdracht nog niet rond is. Afzeggen kost niets als het meer dan 48 uur voor aanvang gebeurt. Laat uw eigen klant dus vóór die tijd beslissen, dan loopt u geen risico op uren die u niet kunt doorberekenen.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/catering-event.jpg",
        heroEyebrow: "Catering personeel",
        title: "Catering personeel inhuren: volledige brigades in loondienst",
        breadcrumbLabel: "Catering personeel inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            In een restaurant zijn stroom, warm water en een koelcel er gewoon. In een loods, een tuin of
            een grachtenpand moet u ze regelen. Ontbreekt er iets, dan staat ook een goede kok stil.
            Bekijk dus eerst de plek en vraag dan pas mensen aan.
          </p>
        ),
        body: (
          <>
            <h2>Eerst de plek, dan de ploeg</h2>
            <p>Loop de locatie na met deze lijst. Elk antwoord dat tegenvalt, kost mensen of tijd.</p>
            <ul>
              <li>
                <strong>Stroom.</strong> Hoeveel groepen zijn er, en wat vragen uw ovens samen? Vraag het
                aan de beheerder en zet de koffiemachine op een andere groep.
              </li>
              <li>
                <strong>Water.</strong> Is er stromend warm en koud water bij de werkplek, met zeep en
                papier? Zonder dat kan niemand goed zijn handen wassen.
              </li>
              <li>
                <strong>Koeling.</strong> Bederfelijk eten blijft op 7 graden of kouder, warm eten boven
                60 graden. Waar staat de koelwagen, en hoe ver is dat van de plek waar u opmaakt?
              </li>
              <li>
                <strong>Laden.</strong> Is er een lift, en past uw kar erin? Tussen welke tijden mag de
                bus voor de deur staan? Een trap betekent een extra paar handen.
              </li>
              <li>
                <strong>Opmaken.</strong> Honderd borden naast elkaar vragen een lange tafel. Is die er
                niet, dan maakt u op in rondes en duurt een gang langer.
              </li>
              <li>
                <strong>Afwas en vuil.</strong> Gaat het vieze servies mee terug of moet het daar schoon?
                Waar blijven vet en restafval?
              </li>
            </ul>
            <p>
              De temperaturen staan in de{" "}
              <InlineLink href="https://www.nvwa.nl/documenten/eten-drinken-roken/markten-en-evenementen/publicaties/checklist-veilig-omgaan-met-eten-op-markten-en-evenementen">
                checklist van de NVWA
              </InlineLink>
              , de regels voor water en zeep in{" "}
              <InlineLink href="https://www.nvwa.nl/onderwerpen/voedselveiligheid/voedselveilig-werken-in-horeca-ambacht-en-retail/markten-en-evenementen">
                de uitleg over markten en evenementen
              </InlineLink>
              . Wat een gast over allergenen moet kunnen zien, legt{" "}
              <Source of="allergensAtBuffet">KHN uit voor feest en buffet</Source>. Alles gelezen op 22
              december 2026.
            </p>

            <h2>Wie doet wat, van productiekeuken tot afbreken</h2>
            <ul>
              <li>
                <strong>De dag ervoor, in uw productiekeuken.</strong> Snijden, garen, terugkoelen,
                inpakken. Een commis of keukenhulp met een duidelijke lijst komt hier ver.
              </li>
              <li>
                <strong>Laden en opbouwen.</strong> Keukenhulpen. Laat ze de kratten zelf inpakken, dan
                weten ze op locatie waar alles zit.
              </li>
              <li>
                <strong>Afmaken en uitgeven.</strong> Koks die zonder vaste keuken kunnen werken. Vraag
                daar bij de aanvraag naar, want niet elke restaurantkok heeft dat gedaan.
              </li>
              <li>
                <strong>Gasten.</strong> Bediening die ook tafels neerzet en glazen poetst, want op
                locatie staat er niets klaar.
              </li>
              <li>
                <strong>Afbreken.</strong> Plan hier eigen uren voor, met mensen die dan nog fris zijn.
              </li>
            </ul>

            <h2>Eén ploeg redt het vaak niet</h2>
            <p>
              Een voorbeeld. U laadt om 10.00 uur, de gasten gaan om 23.00 uur weg en om 01.00 uur is de
              zaal leeg. Dat is een dag van vijftien uur. Volgens de wet mag een volwassene hooguit twaalf
              uur per dienst werken en volgt daarna in de regel elf uur rust. Dezelfde mensen kunnen dit
              dus niet van begin tot eind doen, en de volgende ochtend om 08.00 uur ook niet opnieuw
              laden.
            </p>
            <p>
              Vraag daarom twee ploegen aan die elkaar een uur overlappen. De eerste laadt, bouwt op en
              bereidt voor. De tweede geeft uit en breekt af. Spreek af wie er tijdens dat uur overdraagt.
              Werkt de tweede ploeg langer door dan 01.00 uur, dan is het voor de wet een nachtdienst en
              gelden er strengere grenzen. Bronnen:{" "}
              <InlineLink href="https://ondernemersplein.overheid.nl/werktijden/">
                Ondernemersplein over werktijden
              </InlineLink>{" "}
              en{" "}
              <InlineLink href="https://www.rijksoverheid.nl/onderwerpen/werktijden/vraag-en-antwoord/hoe-lang-mag-nachtdienst-duren">
                Rijksoverheid over nachtdiensten
              </InlineLink>
              , gelezen op 22 december 2026.
            </p>

            <h2>Zet dit in uw aanvraag</h2>
            <p>
              Het adres waar de dienst begint, het laadadres als dat anders is, wie er de leiding heeft en
              wat een kok zelf meebrengt: messen, koksbuis, veiligheidsschoenen. Gaat het om één feest en
              wilt u weten hoeveel mensen u nodig heeft, reken dan mee bij{" "}
              <InlineLink href="/evenement-personeel-inhuren">personeel voor een evenement</InlineLink>.
            </p>
          </>
        ),
        offers: [
          { name: "Keukenhulp", pricePerHour: site.pricing.keukenhulp },
          { name: "Bediening", pricePerHour: site.pricing.bediening },
          { name: "Commis", pricePerHour: site.pricing.commis },
          { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
        ],
        faqHeading: "Vragen van cateraars",
        faqs: FAQS,
        cta: {
          heading: "Een klus op locatie?",
          body: "Beschrijf de plek in de toelichting: wat er staat, wat er ontbreekt en hoe laat u laadt.",
        },
      }}
    />
  );
}
