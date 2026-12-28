import type { Metadata } from "next";
import { Source } from "@/components/LegalSource";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";

const SLUG = "horeca-uitzendbureau-amsterdam";
const TITLE = "Horeca uitzendbureau Amsterdam: vraag dit eerst";
const DESCRIPTION =
  "Vraag een horeca uitzendbureau vooraf wat er in het uurtarief zit, wat afzeggen kost en of het straks nog mag uitlenen. Met ons antwoord erbij.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

/** The law, its dates and the register: the official pages that the text below links to. */
const FAQS: FAQ[] = [
  {
    q: "Geldt de Wtta, de nieuwe uitleenwet, ook voor mijn restaurant of hotel?",
    a: "Ja, zodra u mensen inhuurt via een bureau. Vanaf 1 januari 2028 mag u dat alleen nog bij een bureau met een toelating of ontheffing, of bij een bureau dat onder de overgangsregeling valt. Doet u het toch bij een ander, dan kunt u zelf ook een boete krijgen: in principe 10.000 euro per ingehuurde kracht, of 5.000 euro als uw zaak geen rechtspersoon is.",
  },
  {
    q: "Hoe controleer ik of een uitzendbureau mag uitlenen?",
    a: "In het openbare register van de Nederlandse Autoriteit Uitleenmarkt (NAU). Dat gaat naar verwachting open op 1 juli 2027 en is gratis. U ziet er welk bureau een toelating of ontheffing heeft en welk bureau onder de overgangsregeling valt. Ook nu moet u al iets nakijken: of het bureau in het Handelsregister staat als bedrijf dat personeel uitleent. Dat doet u tot 2028 met de Waadi-check van de KVK.",
  },
  {
    q: "Welke gegevens moet ik aan het uitzendbureau geven?",
    a: "De arbeidsvoorwaarden die bij u gelden voor hetzelfde soort werk: loon, toeslagen, vergoedingen, vrije dagen en pensioen. Dat is verplicht, want het bureau moet daarmee bepalen wat een uitzendkracht krijgt. Heeft u een cao of een eigen regeling, stuur die dan mee.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/restaurant-interior.jpg",
        heroEyebrow: "Horeca uitzendbureau",
        title: "Horeca uitzendbureau Amsterdam: premium, 100% loondienst",
        breadcrumbLabel: "Horeca uitzendbureau Amsterdam",
        description: DESCRIPTION,
        intro: (
          <p>
            Bureaus lijken op elkaar tot er iets misgaat. Het verschil zit in de afspraken: wat betaalt
            u als u afzegt, wie schrijft de uren op, wat gebeurt er bij ziekte? Stel de vragen
            hieronder aan elk bureau, ook aan ons. Onze antwoorden komen uit onze{" "}
            <InlineLink href="/algemene-voorwaarden">algemene voorwaarden</InlineLink>.
          </p>
        ),
        body: (
          <>
            <h2>Zes vragen voordat u inhuurt</h2>
            <h3>1. Komt iemand in loondienst of als zelfstandige?</h3>
            <p>
              Laat het per persoon schriftelijk bevestigen. Het maakt uit voor de loonheffing en voor
              wie aansprakelijk is als er iets niet klopt.
            </p>
            <h3>2. Wat zit er in het uurtarief?</h3>
            <p>
              Vraag naar vakantiegeld, reiskosten, toeslagen op zon- en feestdagen en btw.{" "}
              <strong>Bij ons</strong> zitten loonheffing, sociale lasten, vakantiegeld en ziekterisico
              in het tarief. De btw komt erbij. Reiskosten en toeslagen staan niet in dat rijtje, dus
              vraag ernaar bij uw aanvraag.
            </p>
            <h3>3. Wat kost afzeggen?</h3>
            <p>
              <strong>Bij ons</strong> niets als het meer dan 48 uur voor de dienst is. Tussen 48 en 24
              uur betaalt u de helft van de geplande uren, binnen 24 uur alle geplande uren.
            </p>
            <h3>4. Wat gebeurt er als iemand ziek wordt?</h3>
            <p>
              Vraag niet alleen of er vervanging komt, maar ook wat u betaalt als dat niet lukt.{" "}
              <strong>Bij ons</strong> is vervanging geen belofte: wij zoeken binnen redelijke termijn
              iemand anders. Is er niemand, dan betaalt u de uren die wegvallen niet.
            </p>
            <h3>5. Wie schrijft de uren op, en wie tekent?</h3>
            <p>
              <strong>Bij ons</strong> vult degene die werkte de uren in en keurt u ze goed of stuurt u
              ze terug. U heeft vijf werkdagen om bezwaar te maken. De factuur gaat over de gewerkte
              uren.
            </p>
            <h3>6. Mag ik iemand later zelf in dienst nemen?</h3>
            <p>
              Vraag vooraf wat dat kost. <strong>Bij ons</strong> geldt een vergoeding in de eerste
              twaalf maanden na de eerste plaatsing. Hoeveel, en waar u nog meer op let, staat bij{" "}
              <InlineLink href="/hospitality-recruitment">personeel in vaste dienst</InlineLink>.
            </p>

            <h2>De zevende vraag: mag het bureau straks nog uitlenen?</h2>
            <p>
              Uitzendbureaus krijgen een toelatingsplicht. Dat regelt de Wet toelating
              terbeschikkingstelling van arbeidskrachten, de Wtta. De Nederlandse Autoriteit
              Uitleenmarkt (NAU) beslist wie mag uitlenen. Dit zijn de data:
            </p>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Datum</th>
                    <th scope="col">Wat er dan geldt</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>31 december 2026</td>
                    <td>Laatste dag waarop een bureau zich aanmeldt voor de overgangsregeling</td>
                  </tr>
                  <tr>
                    <td>1 januari 2027</td>
                    <td>
                      De wet gaat in. Bureau en inhuurder leggen het uitlenen vast in hun administratie
                    </td>
                  </tr>
                  <tr>
                    <td>1 mei tot en met 30 juni 2027</td>
                    <td>Aangemelde bureaus vragen hun toelating of ontheffing aan</td>
                  </tr>
                  <tr>
                    <td>1 juli 2027</td>
                    <td>Verwachte opening van het openbare register</td>
                  </tr>
                  <tr>
                    <td>1 januari 2028</td>
                    <td>
                      Uitlenen en inhuren mag alleen nog met toelating, ontheffing of overgangsregeling.
                      De Arbeidsinspectie gaat controleren
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Vraag een bureau dus nu al of het zich heeft aangemeld en wanneer het de toelating
              aanvraagt. Niet elk bureau is verplicht zich aan te melden. Hoort u ‘nee’, vraag dan
              waarom het niet nodig is. Zet in de afspraken wat er gebeurt als een toelating uitblijft of
              vervalt.
            </p>
            <p>
              Wacht met uw eigen administratie niet tot 2028. Vanaf 1 januari 2027 moet er uiterlijk op
              de eerste werkdag in staan dat het bureau personeel aan u uitleent. Schrijf er meteen bij
              wie via welk bureau komt. Is het register open, bewaar dan ook wat u er heeft gezien, met de
              datum.
            </p>
            <p>
              Bronnen: <Source of="lenderCheck">checklist voor inleners van de NAU</Source>,{" "}
              <Source of="lenderLawStart">Staatsblad over de ingangsdata</Source>,{" "}
              <Source of="lenderFines">Rijksoverheid over de boetes</Source> en{" "}
              <InlineLink href="https://ondernemersplein.overheid.nl/personeel/inhuren/personeel-inhuren-en-uitlenen-waadi-registratie-en-waadi-check/">
                Ondernemersplein over de Waadi-check
              </InlineLink>
              , gelezen op 22 december 2026.
            </p>

            <h2>Wat een bureau van u wil weten</h2>
            <p>
              Vanaf 31 december 2026 moeten uitzendkrachten arbeidsvoorwaarden krijgen die gelijk of
              gelijkwaardig zijn aan die van uw eigen mensen in vergelijkbaar werk. Een bureau dat daar
              niet naar vraagt, kan het ook niet uitrekenen. Wij vragen in het klantportaal onder meer
              welke cao u volgt en wat u met reiskosten en overwerk doet. Leg die gegevens klaar, dan
              houdt het uw eerste dienst niet op.
            </p>
            <p>
              Bronnen:{" "}
              <InlineLink href="https://www.rijksoverheid.nl/actueel/nieuws/2026/12/16/szw-wat-verandert-er-op-1-januari-2027">
                Rijksoverheid over de regels in 2027
              </InlineLink>{" "}
              en <Source of="termsToPassOn">KHN over wat u doorgeeft</Source>, gelezen op 22 december 2026.
            </p>
            <p>
              Betaalt een bureau zijn belasting niet, dan kan de Belastingdienst ook bij u aankloppen. Hoe
              dat werkt en wat u ertegen doet, leest u op de pagina over{" "}
              <InlineLink href="/payroll-chef-inhuren">inhuren via payroll</InlineLink>.
            </p>

            <h2>Hoe werkt het juridisch?</h2>
            <p>
              Alle medewerkers zijn bij Chef &amp; Serve in loondienst. Wij dragen loonheffing, sociale
              lasten, vakantiegeld en ziekte af. Wij factureren een all-in uurtarief. U hoeft dus
              niet te beoordelen of iemand echt zelfstandig is.
            </p>
          </>
        ),
        faqHeading: "Vragen over de regels voor inhuren",
        faqs: FAQS,
        cta: {
          heading: "Stel uw vragen ook aan ons",
          body: "Zet ze in de toelichting van uw aanvraag, of mail en bel als u eerst antwoord wilt.",
        },
      }}
    />
  );
}
