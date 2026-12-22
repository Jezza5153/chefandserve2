import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import type { FAQ } from "@/lib/faqs";
import {
  breadcrumbNode,
  buildGraph,
  faqPageNode,
  webpageNode,
} from "@/lib/schema";
import { site } from "@/lib/site";

const TITLE = `${site.name} | Koks en bediening voor de horeca in Amsterdam`;
const DESCRIPTION =
  "Koks, keukenhulpen en bediening voor hotels, restaurants, cateraars en evenementen in Amsterdam en de Randstad. Vraag iemand aan of meld u aan als kok.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/" },
};

const serviceTiles = [
  {
    title: "Een kok voor de keuken",
    body:
      "Uw souschef is ziek, of de zaterdag zit vol. U vraagt een kok aan op het niveau dat u mist, van commis tot chef de cuisine.",
    image: "/images/service-chefs.jpg",
    alt: "Twee koks overleggen aan het werkblad",
    href: "/chef-inhuren",
  },
  {
    title: "Mensen voor een feest of diner",
    body:
      "Een bruiloft, een congresdiner of catering op locatie. U vraagt koks en bediening aan voor die ene dag, met tijden en aantallen.",
    image: "/images/hotel-banquet.jpg",
    alt: "Gedekte tafel met wijnglazen",
    href: "/catering-personeel-inhuren",
  },
  {
    title: "Iemand in vaste dienst",
    body:
      "De plek komt elke week terug. Dan zoeken wij iemand die bij u in dienst komt, in plaats van een invaller.",
    image: "/images/restaurant-interior.jpg",
    alt: "Medewerker maakt een restauranttafel klaar",
    href: "/hospitality-recruitment",
  },
] as const;

const offerLinks = [
  { label: "Horeca personeel inhuren", href: "/horeca-personeel-inhuren" },
  { label: "Horeca freelancer", href: "/horeca-freelancer" },
  { label: "Chef inhuren", href: "/chef-inhuren" },
  { label: "Keuken personeel inhuren", href: "/keuken-personeel-inhuren" },
  { label: "Restaurant personeel inhuren", href: "/restaurant-personeel-inhuren" },
  { label: "Hotel personeel inhuren", href: "/hotel-personeel-inhuren" },
  { label: "Catering personeel inhuren", href: "/catering-personeel-inhuren" },
  { label: "Evenementen personeel inhuren", href: "/evenement-personeel-inhuren" },
  { label: "Bediening inhuren", href: "/bediening-inhuren" },
  { label: "Kok inhuren in Amsterdam", href: "/kok-inhuren-amsterdam" },
] as const;

const processSteps = [
  {
    n: "01",
    title: "U vraagt aan",
    body:
      "Welke functie, welke dag, hoeveel mensen en wat voor zaak. Weet u iets nog niet, dan laat u het open.",
  },
  {
    n: "02",
    title: "Wij stellen iemand voor",
    body:
      "Maarten of Gina kiest wie er past. U leest de naam, het niveau en de ervaring, en kunt daar iets op zeggen.",
  },
  {
    n: "03",
    title: "U krijgt een bevestiging",
    body:
      "In de mail leest u wie er komt, waar en hoe laat. Dan pas staat de dienst vast. Het tarief is voor die tijd met u afgesproken.",
  },
  {
    n: "04",
    title: "U keurt de uren goed",
    body:
      "Na de dienst vult de medewerker de gewerkte uren in. Kloppen ze, dan geeft u akkoord. Daarna komt de factuur.",
  },
] as const;

const FAQS: FAQ[] = [
  {
    q: "Wat moet ik weten voordat ik personeel aanvraag?",
    a: "Alleen welke functie u mist en hoe wij u bereiken. Een datum, begin- en eindtijd en het aantal mensen helpen ons sneller te kiezen, maar u kunt ze ook later doorgeven. Vertel in de toelichting wat voor keuken of zaal het is, want een ontbijt voor een hotel vraagt iemand anders dan een diner met zes gangen.",
  },
  {
    q: "Kan ik alleen bediening aanvragen, zonder kok?",
    a: "Ja. In het formulier kiest u bediening of runner. U hoeft er geen kok bij te nemen, en andersom ook niet.",
  },
  {
    q: "In welke steden werkt Chef & Serve?",
    a: "In Amsterdam, Den Haag, Rotterdam, Utrecht en de plaatsen eromheen. Ligt uw zaak daarbuiten, vul dan toch de plaats in. Wij vertellen u of er iemand is die de reis wil maken.",
  },
  {
    q: "Is Chef & Serve een uitzendbureau of een wervingsbureau?",
    a: "Allebei. Voor een dienst of een drukke periode komt iemand tijdelijk bij u werken en krijgt u een factuur over de gewerkte uren. Zoekt u iemand die blijft, dan kiest u in het formulier voor werving en selectie en komt die persoon bij u in dienst.",
  },
  {
    q: "Waar meld ik mij aan als ik zelf werk zoek?",
    a: "Op de pagina Werken bij Chef & Serve staat stap voor stap hoe het gaat, van aanmelden tot uitbetalen. Het aanmeldformulier vraagt naar naam, woonplaats, functie en ervaring. Een cv is daarvoor nog niet nodig.",
  },
];

export default function HomePage() {
  const url = `${site.url}/`;
  const pageGraph = buildGraph(
    webpageNode({
      url,
      name: TITLE,
      description: DESCRIPTION,
    }),
    breadcrumbNode([{ name: site.name, url }]),
    faqPageNode({ url, faqs: FAQS }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      {/* ============ HERO — full-bleed video ============ */}
      <section className="relative flex min-h-[max(78vh,560px)] w-full overflow-hidden bg-ink-900 text-white">
        <video
          className="absolute inset-0 h-full w-full object-cover"
          src="/images/hero-video.mp4"
          poster="/images/hero-poster.jpg"
          autoPlay
          loop
          muted
          playsInline
          aria-hidden="true"
        />
        {/* Dark enough for white text on the lightest frame (4.5:1), like the photos further down */}
        <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/65 to-black/80" />

        <div className="relative z-10 mx-auto flex w-full max-w-container flex-col items-start justify-end px-4 pb-16 pt-12 md:pb-24">
          <p className="mb-4 font-ui text-xs uppercase tracking-[0.3em] text-white">
            Horeca uitzendbureau in Amsterdam
          </p>
          <h1 className="max-w-4xl font-serif text-4xl leading-[1.1] text-white md:text-6xl lg:text-[72px]">
            Koks en bediening voor uw hotel, restaurant of evenement
          </h1>
          <p className="mt-6 max-w-xl text-base leading-relaxed text-white/85 md:text-lg">
            In Amsterdam en de rest van de Randstad. Voor één dienst, een paar
            weken of een vaste plek. U vraagt aan, wij stellen iemand voor.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <IntakeButton light />
            <Link
              href="/our-offer"
              className="rounded-full border border-white px-6 py-3 font-ui text-xs font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-white hover:text-ink-900"
            >
              Bekijk aanbod en prijzen
            </Link>
          </div>
        </div>
      </section>

      {/* ============ Burgundy band — tagline ============ */}
      <section className="bg-burgundy py-12 text-white md:py-16">
        <div className="mx-auto max-w-container px-4 text-center">
          <p className="font-ui text-xs uppercase tracking-[0.3em] text-cream">
            Onze belofte
          </p>
          <h2 className="mx-auto mt-3 max-w-3xl font-serif text-2xl leading-snug text-white md:text-4xl">
            100% loondienst. Persoonlijke match. Premium kwaliteit. Geen
            ZZP-risico.
          </h2>
          <p className="mx-auto mt-5 max-w-2xl leading-relaxed text-white/85">
            200+ gescreende koks en chefs in actief netwerk. Wet DBA compliant.
            Binnen 24 uur inzetbaar in Amsterdam en de Randstad.
          </p>
        </div>
      </section>

      {/* ============ Two doorways — full-bleed photos ============ */}
      <section className="grid grid-cols-1 md:grid-cols-2">
        <Link
          href={site.intake.client}
          className="group relative flex h-[60vh] min-h-[480px] items-end overflow-hidden"
        >
          <Image
            src="/images/doorway-chef.jpg"
            alt="Kok maakt een bord op"
            fill
            sizes="(min-width: 768px) 50vw, 100vw"
            className="object-cover transition-transform duration-700 group-hover:scale-105"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/60 to-transparent" />
          <div className="relative z-10 w-full px-8 pb-12 text-center md:px-12 md:pb-16">
            <h3 className="font-serif text-4xl leading-[1.1] text-white md:text-5xl lg:text-6xl">
              <span className="block">Op zoek naar</span>
              <span className="block underline decoration-1 underline-offset-8 group-hover:decoration-cream">
                een chef?
              </span>
            </h3>
            <p className="mt-4 font-ui text-xs uppercase tracking-[0.3em] text-white">
              Naar het aanvraagformulier →
            </p>
          </div>
        </Link>

        <Link
          href="/work-with-us"
          className="group relative flex h-[60vh] min-h-[480px] items-end overflow-hidden"
        >
          <Image
            src="/images/doorway-werk.jpg"
            alt="Twee koks aan het werk in de keuken"
            fill
            sizes="(min-width: 768px) 50vw, 100vw"
            className="object-cover transition-transform duration-700 group-hover:scale-105"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/60 to-transparent" />
          <div className="relative z-10 w-full px-8 pb-12 text-center md:px-12 md:pb-16">
            <h3 className="font-serif text-4xl leading-[1.1] text-white md:text-5xl lg:text-6xl">
              <span className="block">Op zoek naar</span>
              <span className="block underline decoration-1 underline-offset-8 group-hover:decoration-cream">
                werk?
              </span>
            </h3>
            <p className="mt-4 font-ui text-xs uppercase tracking-[0.3em] text-white">
              Zo werkt het bij ons →
            </p>
          </div>
        </Link>
      </section>

      {/* ============ 3-up service tiles with photos + captions ============ */}
      <section className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-16 text-center">
            <p className="font-ui text-xs uppercase tracking-[0.3em] text-burgundy">
              Wat wij doen
            </p>
            <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
              Waarvoor belt u ons?
            </h2>
          </div>

          <div className="grid gap-10 md:grid-cols-3 md:gap-8">
            {serviceTiles.map((s) => (
              <Link key={s.href} href={s.href} className="group block">
                <div className="relative aspect-[3/4] overflow-hidden">
                  <Image
                    src={s.image}
                    alt={s.alt}
                    fill
                    sizes="(min-width: 768px) 33vw, 100vw"
                    className="object-cover transition-transform duration-700 group-hover:scale-105"
                  />
                </div>
                <h3 className="mt-6 text-center font-serif text-xl text-ink-900 md:text-2xl">
                  {s.title}
                </h3>
                <p className="mt-3 text-center text-sm leading-relaxed text-ink-700">
                  {s.body}
                </p>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* ============ What happens after a request ============ */}
      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-12">
            <p className="font-ui text-xs uppercase tracking-[0.3em] text-burgundy">
              Na uw aanvraag
            </p>
            <h2 className="mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
              Van aanvraag tot factuur in vier stappen
            </h2>
          </div>

          <ol className="grid gap-10 md:grid-cols-2 lg:grid-cols-4">
            {processSteps.map((step) => (
              <li key={step.n}>
                <div className="font-serif text-5xl text-burgundy md:text-6xl">
                  {step.n}
                </div>
                <h3 className="mt-4 font-serif text-xl text-ink-900">
                  {step.title}
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-ink-700">
                  {step.body}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ============ Pages per role and kind of business ============ */}
      <section className="bg-white py-20 md:py-28">
        <div className="mx-auto max-w-container px-4 text-center">
          <p className="font-ui text-xs uppercase tracking-[0.3em] text-burgundy">
            Zoek op functie of soort zaak
          </p>
          <h2 className="mx-auto mt-3 mb-12 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
            Wie mist u?
          </h2>

          <ul className="mx-auto grid max-w-3xl gap-y-5 gap-x-12 text-center md:grid-cols-3">
            {offerLinks.map((s) => (
              <li key={s.href}>
                <Link
                  href={s.href}
                  className="group inline-block font-serif text-lg leading-tight text-ink-900 transition-colors hover:text-burgundy md:text-xl"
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

      {/* ============ Two guides — photo backed ============ */}
      <section className="grid grid-cols-1 md:grid-cols-2">
        <Link
          href="/chef-inhuren-hotel-amsterdam"
          className="group relative flex h-[420px] items-end overflow-hidden bg-ink-900 md:h-[500px]"
        >
          <Image
            src="/images/service-chefs.jpg"
            alt="Koks in een hotelkeuken"
            fill
            sizes="(min-width: 768px) 50vw, 100vw"
            className="object-cover opacity-50 transition-all duration-700 group-hover:scale-105 group-hover:opacity-70"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-ink-900 via-ink-900/80 to-ink-900/50" />
          <div className="relative z-10 p-10 md:p-14">
            <p className="font-ui text-xs uppercase tracking-[0.3em] text-white">
              Gids: hotels
            </p>
            <h3 className="mt-3 font-serif text-2xl leading-snug text-white md:text-3xl">
              Chef inhuren voor uw hotel in Amsterdam
            </h3>
            <p className="mt-4 max-w-md text-sm leading-relaxed text-white/80">
              Welke kok u nodig heeft voor ontbijt, restaurant of banqueting, en
              wat dat kost: een commis vanaf €{site.pricing.commis}, een chef de cuisine
              vanaf €{site.pricing.chefDeCuisine} per uur, excl. btw.
            </p>
            <span className="mt-6 inline-block font-ui text-xs uppercase tracking-[0.18em] text-white group-hover:underline">
              Lees de hotelgids →
            </span>
          </div>
        </Link>

        <Link
          href="/payroll-chef-inhuren"
          className="group relative flex h-[420px] items-end overflow-hidden bg-burgundy md:h-[500px]"
        >
          <Image
            src="/images/service-werving.jpg"
            alt="Kok achter het fornuis"
            fill
            sizes="(min-width: 768px) 50vw, 100vw"
            className="object-cover opacity-30 transition-all duration-700 group-hover:scale-105 group-hover:opacity-40"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-burgundy via-burgundy/80 to-burgundy/50" />
          <div className="relative z-10 p-10 md:p-14">
            <p className="font-ui text-xs uppercase tracking-[0.3em] text-white">
              Gids: payroll
            </p>
            <h3 className="mt-3 font-serif text-2xl leading-snug text-white md:text-3xl">
              Payroll chef inhuren zonder ZZP-risico
            </h3>
            <p className="mt-4 max-w-md text-sm leading-relaxed text-white/80">
              Wat payroll is, wie waarvoor betaalt en waarin het verschilt van
              een zelfstandige kok in uw keuken.
            </p>
            <span className="mt-6 inline-block font-ui text-xs uppercase tracking-[0.18em] text-white group-hover:underline">
              Lees de payroll-gids →
            </span>
          </div>
        </Link>
      </section>

      {/* ============ FAQ ============ */}
      <section className="bg-bg-gray py-20 md:py-28">
        <div className="mx-auto max-w-container px-4">
          <div className="mb-12 text-center">
            <p className="font-ui text-xs uppercase tracking-[0.3em] text-burgundy">
              Veelgestelde vragen
            </p>
            <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-ink-900 md:text-5xl">
              Voordat u het formulier invult
            </h2>
          </div>
          <div className="mx-auto max-w-3xl">
            <FAQAccordion faqs={FAQS} heading="" />
          </div>
        </div>
      </section>

      <ClosingCTA />
    </>
  );
}
