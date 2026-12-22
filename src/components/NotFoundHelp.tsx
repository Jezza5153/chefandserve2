"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { withoutSlash } from "@/lib/seo";
import { navigation, site } from "@/lib/site";

const button =
  "rounded-full px-6 py-3.5 text-center font-ui text-sm font-medium transition-colors";

/**
 * What to do next on the 404 page. Somebody who is logged in and opens an old shift or
 * invoice also lands here, without the public menu: they only need the way back.
 */
export function NotFoundHelp() {
  const portal = usePathname()?.match(/^\/(admin|chef|client)(?=\/|$)/)?.[0];

  if (portal) {
    return (
      <>
        <p className="mt-6 text-ink-700">
          De link is oud, of wat hier stond is verwijderd. Ga terug naar het overzicht en zoek het
          daar op.
        </p>
        <Link
          href={portal}
          className={`${button} mt-8 inline-block bg-burgundy text-white hover:bg-burgundy-900`}
        >
          Naar het overzicht
        </Link>
      </>
    );
  }

  return (
    <>
      <p className="mt-6 text-ink-700">
        De link is oud of er staat een typfout in het adres. Dit helpt misschien verder:
      </p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Link
          href={site.intake.client}
          className={`${button} bg-burgundy text-white hover:bg-burgundy-900`}
        >
          Personeel aanvragen
        </Link>
        <Link
          href={site.intake.chef}
          className={`${button} border border-ink-900 text-ink-900 hover:border-burgundy hover:text-burgundy`}
        >
          Aanmelden als chef
        </Link>
      </div>
      <ul className="mt-10 grid gap-x-8 gap-y-3 sm:grid-cols-2">
        {[
          { label: "Home", href: "/" },
          ...navigation.main,
          ...navigation.services.slice(0, 5),
          { label: "Inloggen", href: "/login" },
        ].map((item) => (
          <li key={item.href}>
            <Link
              href={withoutSlash(item.href)}
              className="text-burgundy underline-offset-4 hover:underline"
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-10 text-ink-700">
        Niet gevonden? Bel{" "}
        <a href={`tel:${site.phone}`} className="text-burgundy underline-offset-4 hover:underline">
          {site.phoneDisplay}
        </a>{" "}
        of mail{" "}
        <a
          href={`mailto:${site.email}`}
          className="text-burgundy underline-offset-4 hover:underline"
        >
          {site.email}
        </a>
        .
      </p>
    </>
  );
}
