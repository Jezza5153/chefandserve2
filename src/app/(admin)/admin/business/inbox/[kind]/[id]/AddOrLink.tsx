import Link from "next/link";

import { btnClass, btnSecondaryClass } from "@/components/forms/Fields";
import type { Difference } from "@/lib/domain/conversions";
import { canJudge, whyNotAdded, type Match, type PersonKind } from "@/lib/domain/new-people";

const WORDS = {
  chef: { asWhat: "chef", question: "Staat deze chef er al?", again: "Toch als nieuwe chef toevoegen" },
  client: { asWhat: "klant", question: "Staat deze klant er al?", again: "Toch als nieuwe klant toevoegen" },
};

/**
 * Add somebody from the inbox, or link to who we have. With a likely double there is no button that
 * just adds: a person reads who it could be and picks.
 */
export function AddOrLink({
  kind,
  same,
  unlike,
  convert,
}: {
  kind: PersonKind;
  same: Match[];
  unlike: Map<string, Difference[]>;
  convert: (formData: FormData) => Promise<void>;
}) {
  const words = WORDS[kind];
  if (same.length === 0) {
    return (
      <form action={convert} className="mt-8 rounded-lg border border-ink-200 bg-white p-5">
        <p className="text-sm text-ink-700">
          We vonden geen {words.asWhat} met dezelfde naam, hetzelfde e-mailadres of telefoonnummer. Toevoegen stuurt geen
          bericht en geeft nog geen login.
        </p>
        <button type="submit" className={`mt-3 ${btnClass}`}>
          Toevoegen als {words.asWhat}
        </button>
      </form>
    );
  }
  return (
    <section className="mt-8 rounded-lg border border-amber-300 bg-amber-50/60 p-5">
      <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {same.some((match) => match.record) ? words.question : "Let op"}
      </h2>
      <p className="mt-1 text-sm text-ink-700">{whyNotAdded(kind, same)}</p>
      <ul className="mt-4 space-y-3">
        {same.map((match) => (
          <li key={match.id} className="rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-700">
            {match.record ? <MatchRecord match={match} unlike={unlike.get(match.id) ?? []} /> : <p>{match.why}</p>}
            {match.record && match.name ? (
              <form action={convert} className="mt-3">
                <input type="hidden" name="linkTo" value={match.id} />
                <button type="submit" className={btnSecondaryClass}>
                  Dit is dezelfde: koppel
                </button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      {canJudge(same) ? (
        <form action={convert} className="mt-4">
          {same.map((match) => (
            <input key={match.id} type="hidden" name="seen" value={match.id} />
          ))}
          <button type="submit" className={btnSecondaryClass}>
            {words.again}
          </button>
          <p className="mt-2 text-xs text-ink-500">Koppelen of toevoegen stuurt geen bericht en geeft geen login.</p>
        </form>
      ) : null}
    </section>
  );
}

function MatchRecord({ match, unlike }: { match: Match; unlike: Difference[] }) {
  return (
    <>
      <p>
        {match.href ? (
          <Link href={match.href} className="font-serif text-base text-burgundy underline-offset-4 hover:underline">
            {match.name}
          </Link>
        ) : (
          <span className="font-serif text-base text-ink-900">{match.name ?? "Onbekend voor jou"}</span>
        )}{" "}
        · {match.why}
      </p>
      {unlike.length > 0 ? (
        <>
          <ul className="mt-2 space-y-1 text-xs">
            {unlike.map((d) => (
              <li key={d.label}>
                {d.label}: hier <strong>{d.form}</strong>, in het profiel {d.here ? <strong>{d.here}</strong> : "nog niets"}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-ink-500">Koppelen verandert niets in het profiel. Klopt daar iets niet, pas het daar aan.</p>
        </>
      ) : null}
    </>
  );
}
