import { type Audience, IntakeButton } from "@/components/forms/IntakeCta";
import { site } from "@/lib/site";

const TEXT = {
  client: {
    eyebrow: "De juiste mensen, op het juiste moment",
    heading: "Klaar om uw team te versterken?",
    body: "Geef rol, periode en aantal door in het formulier. Maarten of Gina kijkt er binnen 4 werkuren naar. Liever direct contact? Mail of bel.",
  },
  chef: {
    eyebrow: "Klaar voor je volgende stap?",
    heading: "Meld je aan als chef",
    body: "Vul het korte formulier in. We nemen binnen één werkdag contact met je op. Liever direct contact? Mail of bel.",
  },
} as const;

const secondary =
  "rounded-full border border-white px-6 py-3 font-ui text-xs font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-white hover:text-ink-900";

/**
 * The dark block that ends a page, once per page: the form first, mail and phone beside it.
 * `to` picks the form and the standard text.
 */
export function ClosingCTA({
  to = "client",
  eyebrow = TEXT[to].eyebrow,
  heading = TEXT[to].heading,
  body = TEXT[to].body,
}: {
  to?: Audience;
  eyebrow?: string;
  heading?: string;
  body?: string;
}) {
  return (
    <section className="bg-ink-900 py-20 text-center text-white md:py-28">
      <div className="mx-auto max-w-container px-4">
        <p className="font-ui text-xs uppercase tracking-[0.3em] text-cream">
          {eyebrow}
        </p>
        <h2 className="mx-auto mt-3 max-w-3xl font-serif text-3xl text-white md:text-5xl">
          {heading}
        </h2>
        <p className="mx-auto mt-6 max-w-xl text-white/75">{body}</p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <IntakeButton to={to} light />
          <a href={`mailto:${site.email}`} className={secondary}>
            Mail ons
          </a>
          <a href={`tel:${site.phone}`} className={secondary}>
            Bel {site.phoneDisplay}
          </a>
        </div>
      </div>
    </section>
  );
}
