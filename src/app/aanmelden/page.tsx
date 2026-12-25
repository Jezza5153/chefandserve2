/**
 * /aanmelden — sign-up choice page.
 *
 * The header has two CTAs: "Inloggen" → /login (for people who already
 * have an account), and "Aanmelden" → this page (for new people).
 *
 * We ask one question — "ben je chef of klant?" — then send them to the
 * matching form on this site. The answers land in /admin/business/inbox, where
 * the office reviews and converts them, and then opens the portal.
 *
 * Marketing layout (ChromeShell renders Header/Footer for this route).
 */

import type { Metadata } from "next";
import Link from "next/link";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Aanmelden: werk zoeken of personeel zoeken",
  description:
    "Twee formulieren, voor koks en bediening die werk zoeken en voor horecazaken die personeel zoeken. Met wat er gebeurt nadat je het hebt verstuurd.",
  alternates: { canonical: "/aanmelden" },
};

export default function AanmeldenPage() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-16 md:py-24">
      <div className="text-center">
        <p className="font-ui text-xs uppercase tracking-[0.18em] text-burgundy">
          Aanmelden
        </p>
        <h1 className="mt-4 font-serif text-4xl text-ink-900 md:text-6xl">
          Wat zoek je?
        </h1>
        <p className="mx-auto mt-6 max-w-xl text-base leading-relaxed text-ink-700 md:text-lg">
          Werk of personeel? Kies het formulier dat bij je past.
          Wij nemen binnen één werkdag persoonlijk contact op.
        </p>
      </div>

      <div className="mt-14 grid gap-6 md:grid-cols-2">
        {/* Chef card */}
        <Card
          eyebrow="Voor koks &amp; horecaprofessionals"
          title="Ik zoek werk"
          body="Werk als kok, keukenhulp of in de bediening bij hotels, restaurants en evenementen. Je geeft door wanneer je kunt en zegt per dienst ja of nee."
          bullets={[
            "Vul in wat je doet en waar je hebt gewerkt. Een cv hoeft nog niet",
            "We bespreken je uurloon in het eerste gesprek",
            "Past het, dan krijg je toegang tot het chefportaal voor je papieren, diensten en uren",
          ]}
          more={{ href: "/work-with-us", label: "Lees eerst hoe het werkt" }}
          cta={{
            href: site.intake.chef,
            label: "Aanmelden als chef",
          }}
        />

        {/* Klant card */}
        <Card
          eyebrow="Voor restaurants, hotels &amp; catering"
          title="Ik zoek personeel"
          body="Een kok of iemand voor de bediening, voor een avond, een week of een seizoen. Reactie binnen 4 werkuren."
          bullets={[
            "200+ gescreende koks in ons netwerk",
            "Maarten of Gina leest de aanvraag en kiest wie past",
            "Het formulier is een vraag. De afspraak ligt pas vast na een schriftelijke bevestiging",
            "Volledig payroll-conform (geen wet-DBA-risico)",
          ]}
          cta={{
            href: site.intake.client,
            label: "Personeel aanvragen",
          }}
          more={{ href: "/our-offer", label: "Bekijk functies en prijzen" }}
        />
      </div>

      <div className="mt-14 text-center text-sm text-ink-700">
        <p>
          Al een account?{" "}
          <Link href="/login" className="font-medium text-burgundy hover:underline">
            Inloggen →
          </Link>
        </p>
      </div>

      <p className="mt-16 text-center text-xs leading-relaxed text-ink-600">
        Voorkeur voor telefonisch contact? Bel{" "}
        <a
          href={`tel:${site.phone}`}
          className="text-burgundy hover:underline"
        >
          {site.phoneDisplay}
        </a>{" "}
        — Maarten of Gina helpt je verder.
      </p>
    </div>
  );
}

/* ----- card component ------------------------------------------------- */

type CardProps = {
  eyebrow: string;
  title: string;
  body: string;
  bullets: string[];
  cta: { href: string; label: string };
  more: { href: string; label: string };
};

function Card({ eyebrow, title, body, bullets, cta, more }: CardProps) {
  return (
    <article className="group flex flex-col rounded-2xl border border-ink-200 bg-white p-8 transition-colors hover:border-burgundy/40 md:p-10">
      <p
        className="font-ui text-xs uppercase tracking-[0.2em] text-burgundy"
        dangerouslySetInnerHTML={{ __html: eyebrow }}
      />
      <h2 className="mt-3 font-serif text-3xl text-ink-900 md:text-4xl">
        {title}
      </h2>
      <p className="mt-4 text-sm leading-relaxed text-ink-700 md:text-base">
        {body}
      </p>

      <ul className="mt-6 space-y-2 text-sm text-ink-700">
        {bullets.map((b) => (
          <li key={b} className="flex items-start gap-2">
            <span
              className="mt-1.5 inline-block size-1.5 shrink-0 rounded-full bg-burgundy"
              aria-hidden
            />
            <span>{b}</span>
          </li>
        ))}
      </ul>

      <div className="mt-8 grow" />

      <Link
        href={cta.href}
        className="inline-block rounded-full bg-burgundy px-6 py-3 text-center font-ui text-xs font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
      >
        {cta.label} →
      </Link>
      <Link
        href={more.href}
        className="mt-4 text-center text-sm font-medium text-burgundy hover:underline"
      >
        {more.label}
      </Link>
    </article>
  );
}
