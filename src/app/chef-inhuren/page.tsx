import type { Metadata } from "next";
import Link from "next/link";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "chef-inhuren";
const TITLE = "Chef inhuren voor uw restaurant of hotel";
const DESCRIPTION =
  "Een chef de partie draait één post, een sous-chef leidt de service, een chef de cuisine leidt de keuken. Zo kiest u, en dit vertelt u vooraf.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const faqs: FAQ[] = [
  {
    q: "Wat is het verschil tussen een kok en een chef?",
    a: "Een kok bereidt gerechten. Een chef heeft daarnaast de verantwoordelijkheid voor een deel van de keuken: een chef de partie voor één post, een sous-chef voor de service, een chef de cuisine voor het geheel. In de praktijk lopen de titels door elkaar, dus beschrijf in uw aanvraag liever het werk dan de functienaam.",
  },
  {
    q: "Kan een ingehuurde chef ook mijn kaart vernieuwen?",
    a: "Dat kan, maar het is een andere opdracht dan een dienst draaien. Zet in uw aanvraag hoeveel gerechten u zoekt, wat ze mogen kosten en hoeveel uur ervoor is. Spreekt u niets af, dan kookt de chef uw bestaande kaart.",
  },
  {
    q: "Kan ik de chef eerst spreken voordat hij begint?",
    a: "Vraag erom bij uw aanvraag. Neemt iemand voor een paar weken uw keuken over, doe het dan altijd: laat hem de koeling, de bestellijst en de ploeg zien. Voor één dienst op één post is een goede briefing genoeg.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/service-werving.jpg",
        heroEyebrow: "Chef inhuren",
        title: "Chef inhuren in Amsterdam: 100% loondienst, geen ZZP-risico",
        breadcrumbLabel: "Chef inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            Kijk eerst wat er wegvalt en pas daarna naar de functienaam. Mist u twee handen op de
            warme kant, dan heeft u iemand anders nodig dan wanneer niemand vanavond de bonnen
            afroept.
          </p>
        ),
        body: (
          <>
            <h2>Welke chef heeft u nodig?</h2>
            <h3>Eén post staat leeg: chef de partie</h3>
            <p>
              De kaart ligt vast, de rest van de ploeg is er en iemand van u leidt de service. De
              chef de partie maakt de mise en place voor zijn post, kookt de bonnen weg en laat een
              lijst achter voor wie er morgen staat.
            </p>
            <h3>Niemand draait de pas: sous-chef</h3>
            <p>
              Uw chef is vrij, ziek of op vakantie. De sous-chef verdeelt de posten, roept de bonnen
              af, proeft en beslist wat er gebeurt als de zeebaars om acht uur op is. Dat lukt alleen
              als u vooraf zegt wat hij of zij mag beslissen.
            </p>
            <h3>De keuken heeft geen chef: chef de cuisine</h3>
            <p>
              Uw chef is vertrokken en de opvolger begint over zes weken. Dan gaat het om meer dan
              koken: bestellen, roosteren, op de kosten letten en de hygiënelijsten bijhouden. Voor
              één avond heeft dat geen zin. Reken op een overdracht en op één vast aanspreekpunt in
              uw bedrijf.
            </p>
            <p>
              Twijfelt u? Vraag uzelf af wie er om half acht beslist als een gerecht op is. Is dat
              iemand van u, dan is een chef de partie genoeg. Is dat niemand, dan zoekt u een
              sous-chef.
            </p>

            <h2>Zo brieft u een chef</h2>
            <ul>
              <li>
                <strong>Het gat.</strong> Wie er wegvalt, op welke dagen en hoe laat.
              </li>
              <li>
                <strong>De ploeg.</strong> Wie er wel staat, en wie van hen zelfstandig werkt.
              </li>
              <li>
                <strong>De kaart.</strong> Het aantal gerechten, met recepten en een foto van elk
                bord als u die heeft.
              </li>
              <li>
                <strong>De drukte.</strong> Het aantal reserveringen per dag, en groepen apart.
              </li>
              <li>
                <strong>De grenzen.</strong> Of de chef een gerecht van de kaart mag halen, mag
                bijbestellen en iemand naar huis mag sturen.
              </li>
              <li>
                <strong>De overdracht.</strong> Wie de chef de eerste dag opvangt en waar de
                bestellijst en de nummers van de leveranciers liggen.
              </li>
            </ul>
            <blockquote>
              <p>
                Voorbeeld: “Sous-chef voor vrijdag en zaterdag, 14.00 tot 23.00 uur. Onze chef is op
                vakantie. Drie eigen koks staan op warm, koud en dessert, u draait de pas. Twaalf
                gerechten, vrijdag 70 gasten, zaterdag 90. U mag een gerecht van de kaart halen,
                bijbestellen gaat via de bedrijfsleider.”
              </p>
            </blockquote>

            <h2>U ziet vooraf wie wij voorstellen</h2>
            <p>
              In het klantportaal staan de naam van de chef, het niveau en de jaren ervaring, met de
              reden waarom wij hem of haar voorstellen. U kunt daarop reageren voordat de dienst
              vaststaat, bijvoorbeeld met “liever iemand die vaker alleen de pas heeft gedraaid”. Dat
              nemen wij mee voordat wij bevestigen.
            </p>

            <h2>Zoekt u net iets anders?</h2>
            <ul>
              <li>
                Een kok zonder leidinggevende taak:{" "}
                <Link href="/kok-inhuren-amsterdam">welke kok past bij welke dienst</Link>.
              </li>
              <li>
                Een proeverijmenu of een besloten diner:{" "}
                <Link href="/premium-kok-inhuren-hotel-restaurant">
                  een kok voor fine dining en private dining
                </Link>
                .
              </li>
              <li>
                Ontbijt, zalen en restaurant onder één dak:{" "}
                <Link href="/chef-inhuren-hotel-amsterdam">de gids voor hotelkeukens</Link>.
              </li>
              <li>
                Een chef die blijft:{" "}
                <Link href="/hospitality-recruitment">werving en selectie voor een vaste plek</Link>.
              </li>
            </ul>
          </>
        ),
        offers: [
          { name: "Chef de partie", pricePerHour: site.pricing.chefDePartie },
          { name: "Sous-chef", pricePerHour: site.pricing.sousChef },
          { name: "Chef de cuisine", pricePerHour: site.pricing.chefDeCuisine },
        ],
        faqHeading: "Vragen over een chef inhuren",
        faqs,
        cta: {
          heading: "Welke chef mist u?",
          body: "Schrijf in het formulier welke post of welke leiding openvalt, op welke dagen en hoe laat. Eerst overleggen kan ook: mail of bel.",
        },
      }}
    />
  );
}
