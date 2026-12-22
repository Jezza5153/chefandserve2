/**
 * The way from a public page to a form: a button near the top and a band at the end.
 * Pages for clients lead to the staff request, pages for chefs to the chef sign-up.
 */
import { ServicePage } from "@/components/ServicePage";
import { site } from "@/lib/site";

const TARGET = {
  client: {
    href: site.intake.client,
    label: "Vraag personeel aan",
    heading: "Liever direct aanvragen?",
    body: "Geef rol, periode en aantal door in het formulier. Maarten of Gina kijkt er binnen 4 werkuren naar.",
  },
  chef: {
    href: site.intake.chef,
    label: "Aanmelden als chef",
    heading: "Meld je aan als chef",
    body: "Vul het korte formulier in. We nemen binnen één werkdag contact met je op.",
  },
} as const;

type Audience = keyof typeof TARGET;

export function IntakeButton({ to = "client", light }: { to?: Audience; light?: boolean }) {
  // `!`: inside running text the page style would turn the letters burgundy on burgundy.
  const colours = light ? "bg-white !text-ink-900 hover:bg-cream" : "bg-burgundy !text-white hover:bg-burgundy-900";
  return (
    <a
      href={TARGET[to].href}
      className={`inline-block rounded-full px-6 py-3 font-ui text-xs font-medium uppercase tracking-[0.18em] transition-colors hover:!no-underline ${colours}`}
    >
      {TARGET[to].label}
    </a>
  );
}

export function IntakeBand({ to = "client" }: { to?: Audience }) {
  return (
    <section className="bg-burgundy py-16 text-center text-white md:py-20">
      <div className="mx-auto max-w-container px-4">
        <h2 className="mx-auto max-w-3xl font-serif text-3xl text-white md:text-4xl">{TARGET[to].heading}</h2>
        <p className="mx-auto mb-8 mt-4 max-w-xl text-white/90">{TARGET[to].body}</p>
        <IntakeButton to={to} light />
      </div>
    </section>
  );
}

/** A service or city page with both ways to the request form, and what its prices mean. */
export function ServiceRequestPage({ data }: React.ComponentProps<typeof ServicePage>) {
  return (
    <>
      <ServicePage
        data={{
          ...data,
          intro: (
            <>
              {data.intro}
              <IntakeButton />
            </>
          ),
          body: (
            <>
              {data.body}
              {data.offers?.some((o) => o.pricePerHour) ? (
                <p>Alle tarieven op deze pagina zijn vanaf-tarieven per uur, excl. btw.</p>
              ) : null}
            </>
          ),
        }}
      />
      <IntakeBand />
    </>
  );
}
