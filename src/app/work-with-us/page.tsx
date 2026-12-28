import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero, SectionLabel } from "@/components/PageHero";
import type { FAQ } from "@/lib/faqs";
import {
  breadcrumbNode,
  buildGraph,
  faqPageNode,
  webpageNode,
} from "@/lib/schema";
import { site } from "@/lib/site";

const SLUG = "work-with-us";
const TITLE = "Werken als kok of in de bediening: zo gaat het";
const DESCRIPTION =
  "Van aanmelden tot uitbetalen in acht stappen: kennismaken, papieren, beschikbaarheid, een dienst kiezen, uren invullen. Lees vooraf hoe het werkt.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const roles = [
  "Chef de cuisine",
  "Sous chef",
  "Chef de partie",
  "Commis",
  "Banqueting chef",
  "Breakfast chef",
  "Patissier",
  "Roomservice kok",
  "Keukenhulp",
  "Bediening / Host",
  "Runner",
  "Eventcoördinatie",
];

/** The way through the chef portal, as somebody without extra options switched on sees it. */
const steps = [
  {
    t: "Je meldt je aan",
    b: "Je naam, je nummer, waar je woont en of je in de keuken of in de bediening werkt. Schrijf er in een paar zinnen bij wat je hebt gedaan.",
  },
  {
    t: "We leren elkaar kennen",
    b: "Aan de telefoon of op kantoor. Je vertelt wat je kunt en welke dagen je zoekt. We bespreken je uurloon in het eerste gesprek. Een bedrag vind je hier niet: salaris in overleg, want een commis en een souschef verdienen niet hetzelfde.",
  },
  {
    t: "Je vult je papieren in",
    b: "Je krijgt een uitnodiging voor het chefportaal. Leg je identiteitsbewijs, BSN en bankrekeningnummer klaar. Je kunt halverwege stoppen en later verdergaan.",
  },
  {
    t: "Je geeft door wanneer je kunt",
    b: "Je agenda begint open. Een dag waarop je niet kunt, zet je dicht, tot acht weken vooruit. Je geeft ook aan hoe ver je wilt reizen en wat je graag doet: ontbijt, hotels, banqueting.",
  },
  {
    t: "Je krijgt een voorstel",
    b: "Je ziet de zaak, de plaats, de tijden en de vergoeding per uur, als die al vaststaat. Heeft de zaak het doorgegeven, dan staat er ook bij wat je aantrekt, waar je parkeert en wat je meeneemt. Je zegt ja of nee, binnen de tijd die in het portaal staat.",
  },
  {
    t: "Wij bevestigen de dienst",
    b: "Pas dan staat hij vast. In de mail en in het portaal lees je waar je moet zijn en wie je contactpersoon is.",
  },
  {
    t: "Je werkt en vult je uren in",
    b: "Ruim een uur na het geplande einde staan je uren klaar in het portaal, met de tijden uit het voorstel. Liep het uit, dan pas je ze aan. Je kiest hoeveel pauze je had en verstuurt ze. De zaak kijkt ze na en daarna wij.",
  },
  {
    t: "Je wordt betaald",
    b: "In het portaal zie je waar je uren zijn: bij de zaak, bij ons, of goedgekeurd voor uitbetaling. Werk je in loondienst, dan gaan goedgekeurde uren mee met de volgende loonrun.",
  },
];

const FAQS: FAQ[] = [
  {
    q: "Heb ik een cv nodig om me aan te melden?",
    a: "Nee. In het formulier schrijf je in een paar zinnen waar je hebt gewerkt en wat je kunt. Een cv kun je later in het portaal toevoegen.",
  },
  {
    q: "Mag ik een dienst weigeren?",
    a: "Ja, bij elk voorstel. Je kunt aantikken waarom: te ver, verkeerd tijdstip, geen ontbijt. Dan weten we wat we je beter niet meer sturen.",
  },
  {
    q: "Wat doe ik als ik na mijn ja toch niet kan?",
    a: "Meld je af in het portaal en kies een reden, bijvoorbeeld ziek of vervoer. Begint de dienst binnen 24 uur, bel dan ook. De zaak hoort van ons dat je verhinderd bent, niet waarom.",
  },
  {
    q: "Wanneer krijg ik mijn geld?",
    a: "Nadat de zaak en wij je uren hebben goedgekeurd. Vul ze dus in zodra ze klaarstaan. Vraag in het eerste gesprek op welke dag er wordt uitbetaald.",
  },
  {
    q: "Krijg ik mijn reiskosten terug?",
    a: "Spreek dat af voordat je begint. Kilometers, parkeergeld en openbaar vervoer dien je in via het portaal, met een foto van je bon. Het is een verzoek: het kantoor kijkt of het klopt met de afspraak.",
  },
  {
    q: "Wie ziet mijn BSN en bankrekeningnummer?",
    a: "Het kantoor heeft ze nodig om je te kunnen betalen. We slaan ze versleuteld op. In het portaal van de zaak staan ze niet.",
  },
];

export default function Page() {
  const url = `${site.url}/${SLUG}`;
  const pageGraph = buildGraph(
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Werken bij Chef & Serve", url },
    ]),
    faqPageNode({ url, faqs: FAQS }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Werken bij Chef & Serve"
        title="Per dienst zeg je ja of nee"
        intro={
          <p>
            Zo werkt het bij Chef &amp; Serve: je geeft door wanneer je kunt en wij sturen
            je een voorstel. Past het niet, dan laat je het gaan. Hieronder staan alle
            stappen, van aanmelden tot uitbetalen.
          </p>
        }
        image="/images/chef-portrait.jpg"
        imageAlt="Kok legt visfilets klaar"
      >
        <IntakeButton to="chef" light />
        <a
          href={`mailto:${site.email}?subject=Sollicitatie%20Chef%20%26%20Serve`}
          className="rounded-full border border-white px-6 py-3 font-ui text-xs font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-white hover:text-ink-900"
        >
          Mail je cv
        </a>
      </PageHero>

      {/* Steps */}
      <section className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-12">
            <SectionLabel>Stap voor stap</SectionLabel>
            <h2 className="mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
              Van aanmelden tot uitbetalen
            </h2>
          </div>

          <ol className="grid gap-10 md:grid-cols-2 lg:grid-cols-4">
            {steps.map((s, i) => (
              <li key={s.t}>
                <div aria-hidden="true" className="font-serif text-5xl text-burgundy md:text-6xl">
                  {String(i + 1).padStart(2, "0")}
                </div>
                <h3 className="mt-4 font-serif text-xl text-ink-900">{s.t}</h3>
                <p className="mt-3 text-sm leading-relaxed text-ink-700">{s.b}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* What to expect */}
      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto grid max-w-container gap-12 px-4 md:grid-cols-2 lg:gap-20">
          <div>
            <SectionLabel>Zekerheid</SectionLabel>
            <h2 className="mt-3 font-serif text-2xl text-ink-900 md:text-3xl">Loondienst-contract</h2>
            <p className="mt-4 leading-relaxed text-ink-700">
              Vast loon, pensioenopbouw, vakantiegeld en doorbetaling bij ziekte. Geen
              ZZP-administratie meer.
            </p>
          </div>
          <div>
            <SectionLabel>Eerlijk is eerlijk</SectionLabel>
            <h2 className="mt-3 font-serif text-2xl text-ink-900 md:text-3xl">
              Dit kunnen we niet beloven
            </h2>
            <p className="mt-4 leading-relaxed text-ink-700">
              Dat er elke week werk is op precies jouw dagen. Laat je veel dagen open en wil je
              wat verder reizen, dan kunnen we je vaker iets voorstellen. Heb je een vast
              aantal uren nodig, zeg dat dan in het eerste gesprek.
            </p>
          </div>
        </div>
      </section>

      {/* Roles strip */}
      <section className="bg-white py-16 md:py-20">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-10 text-center">
            <SectionLabel>Functies</SectionLabel>
            <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-4xl">
              Voor welk werk zoeken we mensen?
            </h2>
          </div>
          <div className="mx-auto flex max-w-3xl flex-wrap justify-center gap-2 md:gap-3">
            {roles.map((r) => (
              <span
                key={r}
                className="inline-block rounded-full border border-gray-200 bg-bg-gray px-4 py-2 font-ui text-sm text-ink-700"
              >
                {r}
              </span>
            ))}
          </div>
          <p className="mt-8 text-center text-ink-700">
            Nog nooit in een hotel gestaan? Lees{" "}
            <Link
              href="/werken-als-chef-kok-tophotels-restaurants"
              className="text-burgundy underline underline-offset-4"
            >
              hoe je je voorbereidt op je eerste dienst
            </Link>
            .
          </p>
        </div>
      </section>

      <section className="bg-bg-gray py-12 md:py-20">
        <div className="mx-auto max-w-3xl px-4">
          <FAQAccordion faqs={FAQS} heading="Vragen van koks en bediening" />
        </div>
      </section>

      <ClosingCTA to="chef" />
    </>
  );
}
