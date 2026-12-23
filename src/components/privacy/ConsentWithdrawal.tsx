/** On the privacy page of both portals: whether there is an agreement, what taking it back does, and the button. */
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { btnSecondaryClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { isConsentEnforced, latestConsent } from "@/lib/consent";
import { takeBackAgreement, type Portal } from "@/lib/domain/consent-withdrawal";
import { formatDutchDay } from "@/lib/dutch-time";
import { INTL_TAG, type Locale } from "@/lib/i18n/locales";
import { requireAuth } from "@/lib/permissions";

import type { Session } from "next-auth";

const WORDS: Record<
  Locale,
  {
    title: string;
    none: string;
    given: (day: string) => string;
    closes: string;
    asksAgain: string;
    rest: string;
    button: string;
    busy: string;
    taken: (day: string) => string;
    staysClosed: string;
    onlyThem: string;
  }
> = {
  nl: {
    title: "Je akkoord op het gebruik van je gegevens",
    none: "Je hebt nog geen akkoord gegeven.",
    given: (day) => `Je gaf akkoord op ${day}. Je kunt het altijd intrekken.`,
    closes:
      "Daarna gaat het portaal voor je dicht, tot je weer akkoord geeft. Je ziet je diensten, uren en facturen niet meer, je kunt er niets invullen of versturen, en de assistent antwoordt niet meer. Deze pagina en uitloggen blijven werken. Mails over je diensten en de agenda op je telefoon lopen door.",
    asksAgain: "In het portaal stopt er dan niets vanzelf. Het vraagt je wel opnieuw om akkoord. Die vraag kun je wegklikken.",
    rest: "Kantoor krijgt bericht dat je het hebt ingetrokken. Diensten die al vaststaan gaan door, tenzij je met kantoor iets anders afspreekt. Uren, facturen en andere administratie moeten we volgens de wet bewaren. Moeten we de rest wissen? Kies dan hierboven voor verwijdering.",
    button: "Trek mijn akkoord in",
    busy: "Even geduld…",
    taken: (day) => `Je hebt je akkoord ingetrokken op ${day}.`,
    staysClosed: "Het portaal blijft dicht tot je weer akkoord geeft.",
    onlyThem: "Je bekijkt het portaal als iemand anders. Alleen die persoon kan het akkoord intrekken, na zelf in te loggen.",
  },
  en: {
    title: "Your agreement on the use of your data",
    none: "You have not agreed yet.",
    given: (day) => `You agreed on ${day}. You can always take this back.`,
    closes:
      "After that the portal is closed for you, until you agree again. You no longer see your shifts, hours and invoices, you cannot fill in or send anything, and the assistant no longer answers. This page and logging out keep working. Emails about your shifts and the calendar on your phone go on.",
    asksAgain: "Nothing in the portal stops by itself. It does ask you to agree again. You can close that question.",
    rest: "The office gets a message that you took it back. Shifts that are already fixed go on, unless you agree something else with the office. By law we have to keep hours, invoices and other administration. Do you want us to erase the rest? Then choose deletion above.",
    button: "Take back my agreement",
    busy: "One moment…",
    taken: (day) => `You took back your agreement on ${day}.`,
    staysClosed: "The portal stays closed until you agree again.",
    onlyThem: "You are viewing the portal as somebody else. Only that person can take the agreement back, after logging in.",
  },
};

async function takeBack(portal: Portal) {
  "use server";
  const session = await requireAuth();
  const h = await headers();
  await takeBackAgreement({
    userId: session.user.id,
    portal: portal === "chef" ? "chef" : "client",
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? undefined,
    userAgent: h.get("user-agent") ?? undefined,
  });
  // Pages the browser still holds may be closed now.
  revalidatePath(portal === "chef" ? "/chef" : "/client", "layout");
}

export async function ConsentWithdrawal({
  portal,
  user,
  locale = "nl",
}: {
  portal: Portal;
  user: Session["user"];
  locale?: Locale;
}) {
  const t = WORDS[locale];
  const consent = await latestConsent({ userId: user.id, kind: portal });
  const day = consent && formatDutchDay(consent.at, { day: "numeric", month: "long", year: "numeric" }, INTL_TAG[locale]);

  return (
    <section className="mt-12">
      <h2 className="font-serif text-2xl text-ink-900">{t.title}</h2>
      {!consent ? (
        <p className="mt-2 text-sm text-ink-700">{t.none}</p>
      ) : !consent.agreed ? (
        // `ConsentGate` looks for this line.
        <p id="agreement-taken-back" role="status" className="mt-2 text-sm text-ink-900">
          {t.taken(day!)} {isConsentEnforced() ? t.staysClosed : null}
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-ink-700">{t.given(day!)}</p>
          <p className="mt-2 text-sm text-ink-700">{isConsentEnforced() ? t.closes : t.asksAgain}</p>
          <p className="mt-2 text-sm text-ink-700">{t.rest}</p>
          {user.impersonator ? (
            <p className="mt-3 text-sm font-medium text-ink-900">{t.onlyThem}</p>
          ) : (
            <form action={takeBack.bind(null, portal)} className="mt-4">
              <SubmitButton busyText={t.busy} className={btnSecondaryClass}>
                {t.button}
              </SubmitButton>
            </form>
          )}
        </>
      )}
    </section>
  );
}
