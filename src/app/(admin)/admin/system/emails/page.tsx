/**
 * Email template gallery — super_admin only.
 *
 * Shows some of the transactional templates rendered with sample data so we can
 * sanity-check before sending real ones. Each preview is sandboxed in an
 * iframe so its inline styles don't bleed into the admin shell.
 *
 * Sister route /admin/system/emails/[template] renders a single template's
 * HTML on its own URL — that's what we point the iframe `src` at.
 */
import Link from "next/link";

import { requirePermission } from "@/lib/permissions";
import { sampleProps, type TemplateKey } from "./_samples";

export const metadata = { title: "Email preview" };
export const dynamic = "force-dynamic";

const TEMPLATES: Array<{
  key: TemplateKey;
  label: string;
  subject: string;
  description: string;
}> = [
  {
    key: "magic-link",
    label: "Magic link",
    subject: "Je inloglink",
    description:
      "Verstuurd wanneer iemand zijn email invult op /login. Geldig 15 min, eenmalig.",
  },
  {
    key: "shift-proposed",
    label: "Shift voorgesteld",
    subject: "Nieuwe shift voor je",
    description:
      "Verstuurd naar de chef zodra Maarten ze als kandidaat plaatst.",
  },
  {
    key: "shift-confirmed-client",
    label: "Shift bevestigd → klant",
    subject: "Je chef is bevestigd",
    description:
      "Verstuurd naar de klant zodra kantoor de plaatsing bevestigt.",
  },
  {
    key: "shift-confirmed-client-proposal",
    label: "Shift bevestigd, voor de klant (voorstel)",
    subject: "Je chef is bevestigd",
    description:
      "Nog niet verstuurd: dezelfde mail met het afgesproken tarief, de voorwaarden en de tekst over uitlenen erbij. Een jurist moet die teksten nog goedkeuren.",
  },
  {
    key: "portal-invite",
    label: "Portal uitnodiging",
    subject: "Welkom bij Chef & Serve",
    description:
      "Verstuurd wanneer chef of klant toegang krijgt tot het portal.",
  },
  {
    key: "document-refused",
    label: "Document niet goedgekeurd → chef",
    subject: "Een document is niet goedgekeurd — Chef & Serve",
    description:
      "Verstuurd naar de chef als kantoor een document afkeurt, met het soort document en de reden. Alleen als berichten over documenten aan staan.",
  },
  {
    key: "hours-corrected",
    label: "Uren gecorrigeerd → chef en klant",
    subject: "Je uren zijn gecorrigeerd: zondag 14 juni 2026",
    description:
      "Verstuurd als kantoor goedgekeurde uren corrigeert: naar de chef met zijn eigen vergoeding, naar de klant met zijn eigen bedrag. Dit is de mail aan de chef.",
  },
  {
    key: "invoice",
    label: "Factuur → klant",
    subject: "Factuur 2026-0012, ordernummer PO-4711 — te voldoen vóór 15 juli 2026",
    description:
      "Verstuurd naar de klant zodra kantoor een factuur verstuurt, met de factuur als PDF erbij. Een creditfactuur gaat op dezelfde manier.",
  },
];

export default async function EmailGalleryPage() {
  await requirePermission("emails", "read");

  return (
    <div className="mx-auto max-w-6xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Email preview
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Transactional templates
      </h1>
      <p className="mt-4 max-w-2xl text-sm leading-relaxed text-ink-700 md:text-base">
        Een paar van de mails van het systeem, met voorbeeldgegevens. Zo zien
        ze eruit bij wie ze krijgt. Het systeem verstuurt er meer; die staan
        hier niet.
      </p>

      <div className="mt-10 grid gap-8 lg:grid-cols-2">
        {TEMPLATES.map((t) => (
          <article
            key={t.key}
            className="overflow-hidden rounded-lg border border-ink-200 bg-white"
          >
            <header className="border-b border-ink-200 px-5 py-4">
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="font-serif text-xl text-ink-900">{t.label}</h2>
                <Link
                  href={`/api/admin/emails/${t.key}`}
                  className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy hover:underline"
                >
                  Open in nieuw tab →
                </Link>
              </div>
              <p className="mt-1 text-xs text-ink-500">
                Subject: <strong className="text-ink-900">{t.subject}</strong>
              </p>
              <p className="mt-2 text-xs leading-relaxed text-ink-700">
                {t.description}
              </p>
            </header>
            <iframe
              src={`/api/admin/emails/${t.key}`}
              className="block h-[480px] w-full border-0 bg-bg-gray"
              title={`${t.label} preview`}
            />
          </article>
        ))}
      </div>

      <details className="mt-12 rounded border border-ink-200 bg-white p-5 text-sm">
        <summary className="cursor-pointer font-ui text-xs font-medium uppercase tracking-wider text-ink-900">
          Sample-data gebruikt voor previews
        </summary>
        <pre className="mt-3 overflow-x-auto rounded bg-bg-gray p-3 text-[11px] leading-relaxed">
          {JSON.stringify(sampleProps, null, 2)}
        </pre>
      </details>
    </div>
  );
}

