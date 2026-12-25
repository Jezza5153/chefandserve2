import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCTA } from "@/components/ClosingCTA";
import { FAQAccordion } from "@/components/FAQAccordion";
import { IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { Source, SourcesChecked } from "@/components/LegalSource";
import { PageHero } from "@/components/PageHero";
import { TrustBanner } from "@/components/TrustBanner";
import type { FAQ } from "@/lib/faqs";
import { breadcrumbNode, buildGraph, faqPageNode, webpageNode } from "@/lib/schema";
import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

const SLUG = "horeca-freelancer";
const TITLE = "Horeca freelancer inhuren: wanneer kan het?";
const DESCRIPTION =
  "Een zzp-kok past bij een eigen opdracht, meestal niet bij een gewone plek in uw rooster. Vanaf 31 december 2026 telt ook het uurtarief mee.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const faqs: FAQ[] = [
  {
    q: "Is een kok met een KvK-nummer automatisch zelfstandig?",
    a: "Nee. Een inschrijving bij de KvK en een btw-nummer zeggen dat iemand een bedrijf heeft, niet dat hij bij u als zelfstandige werkt. Per opdracht telt hoe het werk in de praktijk gaat. Dezelfde kok kan bij de een zzp'er zijn en bij de ander werknemer.",
  },
  {
    q: "Mag een zzp-kok invallen als mijn eigen kok ziek is?",
    a: "Dat u iemand tijdelijk nodig heeft, maakt hem nog geen zelfstandige. Neemt hij de plek van uw kok over, met uw kaart, uw tijden en uw aanwijzingen, dan lijkt dat sterk op een dienstverband. Voor invallen ligt een tijdelijk contract of een bureau meer voor de hand.",
  },
  {
    q: "Ben ik veilig als het via een platform of bemiddelaar loopt?",
    a: "Nee, een tussenpersoon neemt de beoordeling niet over. In juni 2026 oordeelde het Gerechtshof Amsterdam dat mensen die via een platform werkten uitzendkrachten waren, geen zelfstandigen. Kijk dus zelf hoe het werk gaat, ook als het platform zegt dat het geregeld is.",
  },
  {
    q: "Is een zzp-kok van boven de 39 euro per uur wel in orde?",
    a: "Niet vanzelf. Boven de grens geldt alleen het vermoeden van een dienstverband niet. De gewone vragen blijven: wie bepaalt hoe er wordt gewerkt, doet uw personeel hetzelfde en wie draagt het risico.",
  },
];

export default function FreelancerGuidePage() {
  const url = `${site.url}/${SLUG}`;

  const pageGraph = buildGraph(
    webpageNode({
      url,
      name: TITLE,
      description: DESCRIPTION,
      dateModified: publicPages["/horeca-freelancer"],
    }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Horeca freelancer", url },
    ]),
    faqPageNode({ url, faqs }),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Gids: zzp in de keuken"
        title="Horeca freelancer of zzp-kok inhuren: wanneer kan het?"
        intro={<p>{DESCRIPTION}</p>}
        image="/images/chef-portrait.jpg"
        imageAlt="Kok aan het werk"
        size="compact"
      >
        <IntakeButton light />
      </PageHero>

      <article className="mx-auto max-w-3xl px-4 py-20 md:py-28">
        <TrustBanner />

        <div className="prose-cs mt-10">
          <p className="lead">
            Zzp in de horeca is niet verboden. De vraag is of de kok bij u als ondernemer werkt of als
            iemand van de ploeg. Het contract alleen beslist dat niet. Het gaat om hoe er echt wordt
            gewerkt.
          </p>

          <h2>Wanneer het kan</h2>
          <p>
            Een zzp-kok past bij een opdracht met een eigen resultaat en een duidelijk einde. Drie
            voorbeelden:
          </p>
          <ul>
            <li>
              Hij ontwerpt een nieuwe kaart, met recepten en kostprijzen, voor een vaste prijs. Hoe en
              wanneer hij dat doet, bepaalt hij zelf.
            </li>
            <li>
              Hij kookt één weekend zijn eigen menu bij u, met zijn eigen inkoop, spullen en hulp. Valt
              het tegen, dan is dat ook zijn verlies.
            </li>
            <li>
              Hij geeft uw team een dag les in fermenteren. Dat werk doet verder niemand bij u.
            </li>
          </ul>
          <p>
            Eén kenmerk beslist het niet, het gaat om het geheel. De KVK zet{" "}
            <Source of="selfEmployedAssignment">tien kenmerken van een zzp-opdracht</Source> op een rij.
          </p>

          <h2>Wanneer het meestal niet kan</h2>
          <p>
            Hij staat donderdag tot en met zaterdag op de warme kant. U maakt het rooster, het zijn uw
            gerechten en naast hem doet uw eigen kok hetzelfde voor loon. Dan wijst alles naar een
            dienstverband. KHN noemt juist{" "}
            <Source of="selfEmployedInHospitality">gewoon werk in keuken, afwas, bar en bediening</Source>{" "}
            als het werk waarbij u extra moet opletten (9 december 2026). Dat het druk is of dat iemand
            ziek is, verandert daar niets aan. Dat er een platform tussen zit ook niet: in hetzelfde
            bericht staat dat het Gerechtshof Amsterdam in juni 2026 mensen die via een platform werkten
            als uitzendkrachten zag.
          </p>
          <p>
            Papier alleen lost het niet op. Een modelovereenkomst van de Belastingdienst
            kunt u pas gebruiken als u eerst heeft vastgesteld dat het geen loondienst is. Dat kan nog tot
            en met 31 december 2029, staat bij de{" "}
            <Source of="modelContracts">Belastingdienst</Source>.
          </p>

          <h2>Vanaf 31 december 2026 telt het uurtarief mee</h2>
          <p>
            Verdient iemand per uur niet meer dan een vast bedrag, dan mag hij zeggen: ik ben bij u in
            dienst. U moet dan laten zien dat het niet zo is. Dat heet het rechtsvermoeden en het staat in
            een <Source of="presumptionLaw">wet uit 2026</Source>. Het bedrag is{" "}
            <Source of="presumptionAmounts">38 euro op 31 december 2026 en 39 euro vanaf 1 januari 2027</Source>
            .
          </p>
          <ul>
            <li>
              <strong>Het gaat niet vanzelf.</strong> De kok moet er zelf een beroep op doen en zijn
              tarief laten zien. Geeft u hem geen gelijk, dan kan hij naar de rechter.
            </li>
            <li>
              <strong>Een vaste prijs telt ook.</strong> Die wordt gedeeld door alle uren die nodig waren.
              Vraagt een kok 300 euro voor een avond en werkt hij met inkoop, voorbereiding en opruimen
              acht uur, dan is dat 37,50 euro per uur. Dat is onder de grens. Reken zonder btw, en haal
              eerst de kosten voor deze opdracht eraf, zoals de boodschappen. Zo staat het in de{" "}
              <Source of="presumptionSums">toelichting bij de wet</Source>.
            </li>
            <li>
              <strong>Erboven is geen vrijbrief.</strong> De regels voor wie zelfstandig mag werken, zijn
              niet veranderd.
            </li>
          </ul>
          <p>
            Lees de <Source of="presumptionExplained">uitleg van de Rijksoverheid</Source> als een van uw
            zzp&apos;ers rond dit bedrag zit.
          </p>

          <h2>Wat de Belastingdienst doet</h2>
          <p>
            Sinds 1 januari 2025 kan de Belastingdienst weer naheffen als een zzp&apos;er een werknemer
            blijkt, in de regel niet verder terug dan die datum. Sinds 1 januari 2026 kan er ook een
            vergrijpboete bij komen, de{" "}
            <Source of="taxFines">boete voor opzet of grove schuld</Source>. Dat staat bij{" "}
            <Source of="enforcement">handhaving door de Belastingdienst</Source>.
          </p>
          <p>
            Op 1 januari 2027 eindigt de zogenoemde zachte landing en wordt de controle weer gewoon. De
            lichtere verzuimboete blijft voorlopig achterwege, schreef de{" "}
            <Source of="enforcementFrom2027">staatssecretaris van Financiën op 17 december 2026</Source>.
            Een naheffing en een vergrijpboete kunnen wel.
          </p>

          <h2>Vijf vragen voordat u ja zegt</h2>
          <ol>
            <li>Wat levert de kok op, behalve gewerkte uren?</li>
            <li>Wie bepaalt hoe hij werkt, hoe laat hij begint en met wie?</li>
            <li>Doet iemand bij u in loondienst hetzelfde werk?</li>
            <li>Van wie zijn de spullen, en wie betaalt als het misgaat?</li>
            <li>Wat is het tarief als u alle uren meetelt?</li>
          </ol>
          <p>
            Geen enkel antwoord beslist alleen. De Belastingdienst kijkt naar{" "}
            <Source of="employedOrNot">alle omstandigheden samen</Source>. Komt u steeds uit bij uw rooster,
            uw leiding en uw keuken, neem de kok dan in dienst of huur via een bureau in. Wat u in dat
            laatste geval zelf nog moet regelen, staat in{" "}
            <Link href="/payroll-chef-inhuren">de gids over payroll</Link>. Schrijf uw antwoorden op en
            bewaar ze bij de opdracht. Twijfelt u, vul dan samen met de kok de{" "}
            <Source of="selfCheck">keuzehulp van de Rijksoverheid</Source> in. Dat zijn tien vragen.
          </p>
          <p>
            Bent u zelf kok en zoekt u werk? Hoe werken via ons gaat, staat bij{" "}
            <Link href="/work-with-us">werken bij Chef &amp; Serve</Link>.
          </p>
          <SourcesChecked on="2026-12-22" />
        </div>

        <FAQAccordion faqs={faqs} heading="Vragen over zzp in de horeca" />
      </article>

      <ClosingCTA
        heading="Gaat het toch om een gewone dienst?"
        body="Beschrijf de dienst in het formulier: de post, de tijden en hoe lang. Twijfelt u over de vorm, mail of bel dan eerst."
      />
    </>
  );
}
