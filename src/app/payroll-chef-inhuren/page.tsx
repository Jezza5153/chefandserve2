import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { ComparisonTable, standardComparisonRows } from "@/components/ComparisonTable";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { Source, SourcesChecked } from "@/components/LegalSource";
import { PageHero } from "@/components/PageHero";
import { TrustBanner } from "@/components/TrustBanner";
import { payrollPillarFaqs } from "@/lib/faqs";
import { serviceNode } from "@/lib/jsonld";
import { articleNode, breadcrumbNode, buildGraph, faqPageNode, webpageNode } from "@/lib/schema";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

const SLUG = "payroll-chef-inhuren";
const TITLE = "Payroll chef inhuren: wat u zelf regelt";
const DESCRIPTION =
  "Bij payroll staat de chef bij een bureau op de loonlijst en werkt hij in uw keuken. Dit doet het bureau, dit blijft bij u, en dit verandert in 2027.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const offers = [
  { name: "Commis de cuisine", pricePerHour: site.pricing.commis },
  { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
  { name: "Sous-chef", pricePerHour: site.pricing.sousChef },
  { name: "Chef de cuisine", pricePerHour: site.pricing.chefDeCuisine },
];

export default function PayrollPillarPage() {
  const url = `${site.url}/${SLUG}`;

  const pageGraph = buildGraph(
    articleNode({
      url,
      headline: TITLE,
      description: DESCRIPTION,
      datePublished: "2026-04-22",
      dateModified: publicPages["/payroll-chef-inhuren"],
    }),
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Payroll chef inhuren", url },
    ]),
    faqPageNode({ url, faqs: payrollPillarFaqs }),
    serviceNode({
      url,
      name: "Payroll chef inhuren via Chef & Serve",
      type: "Payroll chef inhuren",
      description: DESCRIPTION,
      offers,
    }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Gids: payroll"
        title="Payroll chef inhuren zonder ZZP-risico"
        intro={<p>{DESCRIPTION}</p>}
        image="/images/service-werving.jpg"
        imageAlt="Payroll chef inhuren in Amsterdam"
      >
        <IntakeButton light />
      </PageHero>

      <article className="mx-auto max-w-3xl px-4 py-20 md:py-28">
        <TrustBanner />

        <div className="prose-cs mt-10">
          <p className="lead">
            Payroll haalt de loonadministratie bij u weg, niet de verantwoordelijkheid voor wat er in
            uw keuken gebeurt. Hieronder staat per onderwerp wie wat doet, met de bron erbij.
          </p>

          <h2>Wat is payroll?</h2>
          <p>
            Bij payroll vindt u de chef zelf en spreekt u met hem het loon af. Een payrollbedrijf neemt
            hem in dienst en leent hem aan u uit. Zoekt een bureau de chef voor u, dan heet het
            uitzenden. Zo legt de <Source of="payrollOrAgency">KVK</Source> het uit. In de horeca lopen
            de woorden door elkaar, ook op deze site. Voor u maakt het minder uit dan het lijkt: wat
            hieronder bij u ligt, geldt bij allebei. Eén verschil telt wel. Iemand op payroll heeft
            dezelfde ontslagbescherming als uw eigen mensen, staat in de{" "}
            <Source of="payrollRules">regels voor payrolling</Source>.
          </p>

          <h2>Wie doet wat?</h2>
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Onderwerp</th>
                  <th>Het bureau</th>
                  <th>U</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Loon</td>
                  <td>Betaalt loon, loonheffing, premies en vakantiegeld</td>
                  <td>Keurt de uren goed en betaalt de factuur</td>
                </tr>
                <tr>
                  <td>Arbeidsvoorwaarden</td>
                  <td>Past ze toe</td>
                  <td>Geeft door wat uw eigen mensen krijgen</td>
                </tr>
                <tr>
                  <td>Ziekte</td>
                  <td>Handelt de ziekmelding af en zoekt een vervanger</td>
                  <td>Betaalt niet voor uren die uitvallen</td>
                </tr>
                <tr>
                  <td>Het werk</td>
                  <td>Zoekt iemand met het juiste niveau</td>
                  <td>Geeft leiding en zorgt dat het veilig kan</td>
                </tr>
                <tr>
                  <td>Identiteit</td>
                  <td>Controleert en bewaart een kopie</td>
                  <td>Controleert ook, voordat het werk begint</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h2>Vier dingen die bij u blijven</h2>

          <h3>1. Doorgeven wat uw eigen mensen krijgen</h3>
          <p>
            Vóór de eerste werkdag vertelt u het bureau welke arbeidsvoorwaarden uw eigen personeel
            heeft. Dat staat ook in de{" "}
            <Source of="payrollRules">regels op Ondernemersplein</Source>. Het gaat om
            het hele pakket: loon, vakantiedagen, vakantiegeld, bonus, pensioen en reiskosten,{" "}
            <Source of="termsToPassOn">zegt Koninklijke Horeca Nederland (KHN)</Source>.
          </p>
          <p>
            Voor payroll geldt <Source of="payrollOrAgency">sinds 1 januari 2020</Source> dat de
            voorwaarden minstens gelijk zijn aan die van uw eigen personeel. Vanaf 31 december 2026 staat ook in de wet dat uitzendkrachten minstens
            gelijkwaardige voorwaarden krijgen, schrijft de{" "}
            <Source of="equalTermsStart">minister op 27 november 2026</Source>.
          </p>
          <p>
            Kijk meteen na welke voorwaarden u zelf gebruikt. De{" "}
            <Source of="currentCao">cao voor de horeca</Source> loopt tot en met 31 december 2026. Op 17
            december 2026 meldde KHN dat er geen akkoord over een nieuwe is. Volgens dat bericht, dat u via
            dezelfde pagina vindt, blijft in principe gelden wat uit de oude cao in het contract van uw
            mensen is gekomen. Geef dus door wat u nu echt betaalt en vergoedt.
          </p>

          <h3>2. Weten of het bureau zijn belasting betaalt</h3>
          <p>
            Betaalt een bureau zijn loonbelasting, premies of btw niet, dan kan de Belastingdienst dat
            geld bij u halen. Het gaat dan om de uren die de chef onder uw leiding heeft gewerkt. Voldoet
            u aan drie voorwaarden, dan kan de Belastingdienst besluiten dat u niet aansprakelijk bent:
          </p>
          <ul>
            <li>
              <strong>De g-rekening.</strong> U stort een deel van elke factuur op de geblokkeerde
              rekening van het bureau. Voor werk tot en met 31 december 2026 is dat 25 procent, voor werk
              vanaf 1 januari 2027 35 procent. Is de btw naar u verlegd, dan is het 20 en 28 procent. De
              dag van het werk telt, niet de datum op de factuur.
            </li>
            <li>
              <strong>Het bureau.</strong> Tot en met 30 juni 2027 moet het een erkend keurmerk hebben
              voor het uitlenen van personeel. Vanaf 1 juli 2027 moet het in het openbare register staan
              dat hieronder bij punt 3 aan de orde komt.
            </li>
            <li>
              <strong>Uw administratie.</strong> Die voldoet aan de eisen die de Belastingdienst eraan
              stelt.
            </li>
          </ul>
          <p>
            Alleen storten is dus niet genoeg. Welk keurmerk het is en wat er verder geldt, leest u in de{" "}
            <Source of="hirerLiability">uitleg over inlenersaansprakelijkheid</Source>. Vraag elk bureau,
            ook ons, of het een g-rekening en dat keurmerk heeft. Vraag daarnaast om een verklaring over
            het betalingsgedrag. Ook dat beperkt volgens de{" "}
            <Source of="paymentStatement">Belastingdienst</Source> uw risico.
          </p>

          <h3>3. Controleren of het bureau mag uitlenen</h3>
          <p>
            Op 1 januari 2027 begint de Wet toelating terbeschikkingstelling van arbeidskrachten (Wtta).
            Vanaf die dag meldt een bureau u vooraf dat het personeel uitleent. U zet dat uiterlijk op de
            eerste werkdag in uw administratie, staat in het{" "}
            <Source of="lenderLawStart">Staatsblad</Source>. Vanaf 1 juli 2027 kijkt u in het openbare
            register of het bureau erin staat en bewaart u het bewijs. Noteer ook welke chef van welk
            bureau komt. Tot 2028 kunt u bij de KVK nagaan of een bureau als uitlener geregistreerd
            staat, met de Waadi-check. De{" "}
            <Source of="lenderCheck">checklist voor inleners</Source> loopt het stap voor stap na.
          </p>
          <p>
            Vanaf 1 januari 2028 is inhuren verboden bij een bureau zonder toelating, ontheffing of plek
            in de overgangsregeling. Vanaf dan controleert de Arbeidsinspectie. De boete is in principe
            10.000 euro per persoon voor een bv en 5.000 euro voor een bedrijf zonder rechtspersoon,
            meldt de <Source of="lenderFines">Rijksoverheid op 16 december 2026</Source>. Ook een
            administratie die niet klopt, kan een boete opleveren.
          </p>

          <h3>4. De eerste dag op de werkvloer</h3>
          <p>
            Voordat de chef begint, bekijkt u zijn originele identiteitsbewijs, gaat u na of hij in
            Nederland mag werken en neemt u de gegevens over. Een rijbewijs telt hier niet. Een kopie mag u alleen bewaren als hij van buiten de
            Europese Economische Ruimte en Zwitserland komt, en dan moet het ook, volgens{" "}
            <Source of="identityCheck">Ondernemersplein</Source>. Daarna vertelt u welke risico&apos;s het
            werk heeft en wat u ertegen doet. Bij een ongeluk bent u als inlener aansprakelijk, schrijft
            de <Source of="safeWork">Arbeidsinspectie</Source>.
          </p>

          <h2>Wat verandert er wanneer?</h2>
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Datum</th>
                  <th>Wat</th>
                  <th>Wat u doet</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>31 december 2026</td>
                  <td>
                    <Source of="equalTermsStart">Gelijkwaardige voorwaarden</Source> voor
                    uitzendkrachten staan in de wet
                  </td>
                  <td>Uw arbeidsvoorwaarden op papier zetten en doorsturen</td>
                </tr>
                <tr>
                  <td>1 januari 2027</td>
                  <td>
                    De <Source of="lenderLawStart">Wtta</Source> begint, het deel voor de{" "}
                    <Source of="hirerLiability">g-rekening</Source> gaat naar 35 procent
                  </td>
                  <td>Vastleggen dat het om uitlenen gaat, betalingen aanpassen</td>
                </tr>
                <tr>
                  <td>1 juli 2027</td>
                  <td>
                    U controleert elk bureau in het <Source of="lenderCheck">openbare register</Source>
                  </td>
                  <td>De uitkomst bewaren, met de datum erbij</td>
                </tr>
                <tr>
                  <td>1 januari 2028</td>
                  <td>
                    Inhuren bij een bureau <Source of="lenderFines">zonder toelating</Source> is verboden
                  </td>
                  <td>Stoppen met bureaus die niet in het register staan</td>
                </tr>
              </tbody>
            </table>
          </div>
          <SourcesChecked on="2026-12-22" />

          <h2>Bureau, zzp of zelf in dienst?</h2>
          <p>
            Een zzp&apos;er lijkt minder papierwerk, maar daar ligt de vraag of hij wel zelfstandig is bij
            u. Lees eerst{" "}
            <Link href="/horeca-freelancer">wanneer een zzp-kok kan en wanneer niet</Link>.
          </p>
        </div>

        <ComparisonTable rows={standardComparisonRows} />

        <div className="prose-cs">
          <h2>Wat kost een payroll chef per uur?</h2>
          <ul>
            {offers.map(({ name, pricePerHour }) => (
              <li key={name}>
                {name}: vanaf €{pricePerHour}
              </li>
            ))}
          </ul>
          <p>
            Dit zijn onze laagste tarieven per uur, excl. btw, met loonheffing, premies, vakantiegeld en
            ziekte erin. Uw tarief leggen wij per opdracht schriftelijk vast. Een uitgewerkte avond met
            een kok en bediening staat bij{" "}
            <Link href="/tijdelijk-horeca-personeel">tijdelijk horecapersoneel</Link>.
          </p>
          <p>
            Weet u nog niet welk niveau u zoekt? Zie{" "}
            <Link href="/chef-inhuren">welke chef past bij welk gat</Link>, of{" "}
            <Link href="/premium-kok-inhuren-hotel-restaurant">fine dining en private dining</Link>.
          </p>
        </div>

        <FAQAccordion faqs={payrollPillarFaqs} heading="Vragen over payroll" />
      </article>

      <ClosingCTA
        heading="Wilt u weten hoe dit bij u uitpakt?"
        body="Beschrijf in het formulier welke chef u zoekt en voor hoe lang. Vragen over het papierwerk mag u mailen, bellen kan ook."
      />
    </>
  );
}
