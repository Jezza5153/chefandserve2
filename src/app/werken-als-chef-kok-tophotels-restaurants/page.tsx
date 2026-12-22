import type { Metadata } from "next";
import { IntakeBand, IntakeButton } from "@/components/forms/IntakeCta";
import { JsonLd } from "@/components/JsonLd";
import { PageHero } from "@/components/PageHero";
import {
  breadcrumbNode,
  buildGraph,
  webpageNode,
} from "@/lib/schema";
import { site } from "@/lib/site";

const SLUG = "werken-als-chef-kok-tophotels-restaurants";
const TITLE = "Werken als Chef-kok in Tophotels en Restaurants";
const DESCRIPTION =
  "Werken als chef-kok in Amsterdam? Chef & Serve plaatst bij tophotels en fine-dining restaurants. Loondienst-zekerheid, persoonlijke matching.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}/` },
};

export default function Page() {
  const url = `${site.url}/${SLUG}/`;
  const pageGraph = buildGraph(
    webpageNode({ url, name: TITLE, description: DESCRIPTION }),
    breadcrumbNode([
      { name: "Home", url: `${site.url}/` },
      { name: "Werken als chef-kok", url },
    ]),
  );

  return (
    <>
      <JsonLd data={pageGraph} />

      <PageHero
        eyebrow="Werken als chef-kok"
        title="Werken als Chef-kok bij Tophotels en Restaurants in Amsterdam"
        intro={<p>{DESCRIPTION}</p>}
        image="/images/chef-portrait.jpg"
        imageAlt="Werken als chef-kok"
        size="compact"
      />

      <section className="bg-white py-20 md:py-24">
        <div className="prose-cs mx-auto px-4">
          <p>
            <strong>Werken als chef-kok bij Amsterdamse tophotels en restaurants:</strong> Chef
            &amp; Serve plaatst gescreende chefs bij premium opdrachtgevers. Loondienst-zekerheid,
            geen ZZP-onzekerheid, persoonlijke matching door ervaren chef-eigenaar.
          </p>
          <IntakeButton to="chef" />

          <h2>Wat bieden wij chefs?</h2>
          <ul>
            <li><strong>Loondienst-zekerheid</strong> — vakantiegeld, pensioenopbouw, ziekterisico afgedekt</li>
            <li><strong>Premium opdrachten</strong> — Amsterdamse tophotels en fine-dining</li>
            <li><strong>Flexibele inzet</strong> — kies opdrachten die bij je passen</li>
            <li><strong>Persoonlijke matching</strong> — geen anoniem platform, Maarten kent zijn chefs</li>
            <li><strong>Duidelijk over loon</strong> — we bespreken je uurloon in het eerste gesprek</li>
          </ul>

          <h2>Hoe meld ik mij aan?</h2>
          <p>
            Vul het <a href={site.intake.chef}>aanmeldformulier</a> in, stuur je cv naar{" "}
            <a href={`mailto:${site.email}`}>{site.email}</a> of bel{" "}
            <a href={`tel:${site.phone}`}>{site.phoneDisplay}</a>. We plannen een persoonlijk
            kennismakingsgesprek.
          </p>
        </div>
      </section>

      <IntakeBand to="chef" />
    </>
  );
}
