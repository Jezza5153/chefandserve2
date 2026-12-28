import type { Metadata } from "next";
import { InlineLink } from "@/components/InlineLink";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "bediening-inhuren";
const TITLE = "Bediening inhuren in Amsterdam: runner, ober of host";
const DESCRIPTION =
  "Bediening inhuren? Kies eerst tussen runner, bediening en host. Geef daarna een briefing van tien minuten: kaart, tafels en allergenen.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

/** Allergens and the manager who has to be there: the sources linked below. */
const FAQS: FAQ[] = [
  {
    q: "Hoeveel mensen heb ik nodig in de zaal?",
    a: "Reken met uw drukste half uur, niet met het aantal stoelen. Tel hoeveel tafels er dan tegelijk bestellen, eten krijgen of willen betalen, en hoeveel daarvan één persoon aankan op uw loopafstanden. Kijk ook naar een avond die goed ging: hoeveel mensen stonden er toen? Dat getal zegt meer dan een vuistregel.",
  },
  {
    q: "Kan ingehuurde bediening ook achter de bar staan?",
    a: "Kies in het formulier ‘Anders’ en schrijf op wat iemand moet kunnen: tappen en wijn schenken is iets anders dan cocktails maken. Schenkt u alcohol, dan moet er tijdens openingstijd een leidinggevende aanwezig zijn die op uw vergunning staat. Een ingehuurde kracht staat daar niet vanzelf op, dus regel dat met uw eigen team.",
  },
  {
    q: "Wie zorgt voor de werkkleding?",
    a: "Schrijf bij uw aanvraag wat u verwacht, bijvoorbeeld een zwarte broek, een wit overhemd en dichte schoenen. Dan komt niemand in de verkeerde kleren aan. Kleding die bij uw zaak hoort, zoals een schort of een shirt met logo, legt u zelf klaar.",
  },
  {
    q: "Wat doe ik als het niet klikt met de ingehuurde medewerker?",
    a: "Zeg eerst zelf wat u anders wilt zien. Wie er voor het eerst staat, kent uw manier van werken nog niet. Helpt dat niet, laat het ons dan weten. Na afloop geeft u in het klantportaal sterren en een toelichting; die toelichting lezen alleen wij.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/team-service.jpg",
        heroEyebrow: "Bediening inhuren",
        title: "Bediening inhuren in Amsterdam, in loondienst",
        breadcrumbLabel: "Bediening inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            Iemand die voor het eerst in uw zaak staat, kan prima borden lopen en gasten helpen. Wat zo
            iemand niet kan weten: waar tafel 14 staat, wat er vanavond op is en of er noten in de saus
            zitten. Vraag daarom de juiste rol aan en maak tien minuten vrij voordat de eerste gast binnenkomt.
          </p>
        ),
        body: (
          <>
            <h2>Welke rol heeft u nodig?</h2>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Rol</th>
                    <th scope="col">Doet</th>
                    <th scope="col">Vraag deze als</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Runner</td>
                    <td>Brengt borden, haalt af, vult aan. Neemt geen bestellingen op</td>
                    <td>eten op de pas staat te wachten</td>
                  </tr>
                  <tr>
                    <td>Bediening</td>
                    <td>Heeft een eigen wijk: bestelling, uitserveren, rekening</td>
                    <td>gasten te lang wachten op een kaart of de rekening</td>
                  </tr>
                  <tr>
                    <td>Host</td>
                    <td>Ontvangt, wijst tafels, houdt de reserveringen bij</td>
                    <td>er een rij bij de deur staat en niemand het overzicht heeft</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Een runner is na een korte uitleg aan het werk. Een eigen wijk kost meer tijd, want dan
              moet iemand uw kaart en uw kassa kennen. Is die tijd er niet, laat uw eigen mensen
              dan de wijken doen en vraag een runner aan. De prijs op deze pagina is die voor bediening.
              Voor een runner of host hoort u de prijs bij uw aanvraag. Twijfelt u over de tijden, loop dan eerst{" "}
              <InlineLink href="/restaurant-personeel-inhuren">één avond uur voor uur</InlineLink> na.
            </p>

            <h2>De briefing: tien minuten voor de eerste gast</h2>
            <p>Laat iemand een half uur eerder komen en loop dit langs:</p>
            <ol>
              <li>
                <strong>Tafels.</strong> Geef een plattegrond met nummers mee, op papier.
              </li>
              <li>
                <strong>Kaart.</strong> Wat is er op, wat moet er weg, wat vragen gasten altijd?
              </li>
              <li>
                <strong>Allergenen.</strong> Waar ligt de lijst en wie in de keuken geeft antwoord?
              </li>
              <li>
                <strong>Kassa.</strong> Krijgt iemand een eigen code, of slaat een collega aan?
              </li>
              <li>
                <strong>Toon.</strong> Hoe formeel spreekt uw team gasten aan? Schenkt u bij, of doet
                de gast dat zelf?
              </li>
              <li>
                <strong>Wie beslist.</strong> Eén naam voor klachten, kortingen en gebroken glazen.
              </li>
            </ol>

            <h2>Allergenen: nooit gokken</h2>
            <p>
              U moet gasten kunnen vertellen welke van de 14 wettelijke allergenen in een gerecht zitten.
              Doet u dat mondeling, dan moet ook een invaller het antwoord direct kunnen geven, vóórdat de
              gast bestelt. De informatie moet dan ook op papier of op een scherm staan voor het
              personeel, en een duidelijk bordje moet melden dat gasten ernaar kunnen vragen.
            </p>
            <p>
              Leg de lijst dus bij de pas en niet op kantoor. Wie u inhuurt, hoeft uw recepten niet uit
              het hoofd te kennen, maar moet weten waar de lijst ligt. Staat iets er niet op, dan geeft
              de keuken het antwoord en gokt niemand.
            </p>
            <p>
              Bronnen:{" "}
              <InlineLink href="https://www.nvwa.nl/onderwerpen/allergenen/allergenen-bij-onverpakte-levensmiddelen">
                NVWA over onverpakt eten
              </InlineLink>{" "}
              en, voor wie alcohol schenkt,{" "}
              <InlineLink href="https://khn.nl/kennis/alcoholvergunning">KHN over de vergunning</InlineLink>
              , gelezen op 22 december 2026.
            </p>
          </>
        ),
        offers: [{ name: "Bediening", pricePerHour: site.pricing.bediening }],
        faqHeading: "Vragen over bediening",
        faqs: FAQS,
        cta: {
          heading: "Runner, bediening of host?",
          body: "Kies de rol in het formulier; voor een host kiest u ‘Anders’. Zet kleding, taal en het tijdstip van de briefing in de toelichting.",
        },
      }}
    />
  );
}
