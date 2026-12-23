/**
 * /admin/business/tarieven — the rate card: what a role should cost and earn per hour.
 *
 * Until this existed, nothing in the system knew what a sous-chef ought to cost. Both
 * rates were typed by hand on every shift with no prefill and nothing to check against,
 * so €34 where €43 was meant came straight off the margin and surfaced nowhere.
 *
 * A norm, not a rule. `createShift` only uses these to fill a rate that was left blank,
 * and a deviation is remarked on (on the page of the shift), never blocked — klanten have
 * their own deals and the operator stays the one who decides. settings:write only; values live in
 * `business_settings` under key 'rate_card'.
 */
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { MoneyInput } from "@/components/forms/Fields";
import { getTariefkaart, leesTariefkaart, normMarge, setTariefkaart, type Vakniveau } from "@/lib/domain/rate-card";
import { formatEuro } from "@/lib/hours-labels";
import { formatChefRole } from "@/lib/labels";
import { requirePermission } from "@/lib/permissions";
import { shownAnswer, type Answer } from "@/lib/portal-answers";
import { alsoChanged, refusedBecause } from "@/lib/settings-form";

import { AnswerNote } from "../AnswerNote";

export const metadata = { title: "Tarieven" };
export const dynamic = "force-dynamic";

/** The roles worth carrying a norm. Deliberately not every enum value — "other" has no norm. */
const ROLLEN: Vakniveau[] = [
  "keukenhulp",
  "commis",
  "chef_de_partie",
  "sous_chef",
  "chef_de_cuisine",
  "executive_chef",
  "patissier",
  "banqueting",
  "bediening",
  "host",
  "runner",
  "breakfast",
  "roomservice",
];

const PAGE = "/admin/business/tarieven";
const ANSWERS = {
  1: { tone: "done", text: "Opgeslagen." },
  same: { tone: "done", text: "Er is niets gewijzigd: wat je invulde, stond er al." },
} as const satisfies Record<string, Answer>;

/** Every amount on the form, with what the screen calls it. */
type Veld = { rol: Vakniveau; kant: "klantCents" | "chefCents"; label: string };
const VELDEN = new Map(
  ROLLEN.flatMap((rol): [string, Veld][] => [
    [`${rol}_klant`, { rol, kant: "klantCents", label: `${formatChefRole(rol)}, klant per uur` }],
    [`${rol}_chef`, { rol, kant: "chefCents", label: `${formatChefRole(rol)}, chef per uur` }],
  ]),
);
const bedrag = (cents: unknown) => (typeof cents === "number" ? formatEuro(cents) : "leeg");

export default async function TarievenPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; ook?: string }>;
}) {
  await requirePermission("settings", "write");
  const sp = await searchParams;
  const kaart = await getTariefkaart();
  const ingevuld = Object.keys(kaart).length;
  // Changed by somebody else in the meantime: the address names the fields, the amounts are those of now.
  const ook = String(sp.ook ?? "").split(",").flatMap((naam) => {
    const veld = VELDEN.get(naam);
    return veld ? [`${veld.label} (nu ${bedrag(kaart[veld.rol]?.[veld.kant])})`] : [];
  });
  const answer = shownAnswer(ANSWERS, { ok: sp.ok });

  async function opslaan(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("settings", "write");
    const typed = leesTariefkaart(formData, ROLLEN, formatChefRole);
    if (typed.error !== null) return typed.error;
    const res = await setTariefkaart(typed.kaart, session.user.id, kaart);
    if (!res.ok) {
      return refusedBecause(
        res.clash.map(({ field, was, now }) => `${VELDEN.get(field)!.label} (was ${bedrag(was)}, nu ${bedrag(now)})`),
      );
    }
    const others = res.meanwhile.map(({ field }) => field).join(",");
    redirect(`${PAGE}?ok=${res.saved ? "1" : "same"}${others ? `&ook=${others}` : ""}`);
  }

  return (
    <div className="mx-auto max-w-3xl">
      <header>
        <h1 className="font-serif text-2xl text-ink-900">Tarieven per functie</h1>
        <p className="mt-1 text-sm text-ink-600">
          Wat een functie <strong>hoort</strong> te kosten en te verdienen, per uur. Bij het aanmaken van een dienst
          worden deze bedragen ingevuld als je zelf niets invult. Kies je een tarief dat er ver van af ligt, dan staat
          dat op de pagina van de dienst. Je wordt nooit tegengehouden.
        </p>
        <p className="mt-1 text-sm text-ink-500">
          Dit zijn de kale uurtarieven. Toeslagen voor nacht, weekend of spoed komen hier bovenop en horen niet in
          deze bedragen verwerkt te worden.
        </p>
      </header>

      <AnswerNote
        answer={answer && ook.length > 0 ? { ...answer, tone: "attention" } : answer}
        more={[
          ...(sp.ok === "1" ? [`${ingevuld} ${ingevuld === 1 ? "functie heeft" : "functies hebben"} nu een norm.`] : []),
          ...(ook.length > 0 ? [alsoChanged(ook)] : []),
        ].join(" ")}
      />

      {ingevuld === 0 ? (
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50/60 px-4 py-2.5 text-sm text-amber-900">
          Er staat nog geen enkel standaardtarief. Zolang dat zo is wordt er niets voorgevuld en kan een typefout in
          een tarief nergens opvallen.
        </p>
      ) : null}

      {/* Fresh after every save: a field that still held an older amount would put it back the next time. */}
      <AnswerForm key={JSON.stringify(kaart)} action={opslaan} className="mt-6 space-y-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-ink-200 text-left">
              <th className="pb-2 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">Functie</th>
              <th className="pb-2 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">Klant / uur</th>
              <th className="pb-2 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">Chef / uur</th>
              <th className="pb-2 text-right font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">Tariefmarge</th>
            </tr>
          </thead>
          <tbody>
            {ROLLEN.map((rol) => {
              const norm = kaart[rol];
              const marge = norm ? normMarge(norm) : null;
              return (
                <tr key={rol} className="border-b border-ink-200/60">
                  <td className="py-2 text-ink-900">{formatChefRole(rol)}</td>
                  <td className="py-2">
                    <span className="block max-w-28">
                      <MoneyInput
                        name={`${rol}_klant`}
                        cents={norm?.klantCents ?? null}
                        placeholder="—"
                        aria-label={`${formatChefRole(rol)}, klant per uur`}
                      />
                    </span>
                  </td>
                  <td className="py-2">
                    <span className="block max-w-28">
                      <MoneyInput
                        name={`${rol}_chef`}
                        cents={norm?.chefCents ?? null}
                        placeholder="—"
                        aria-label={`${formatChefRole(rol)}, chef per uur`}
                      />
                    </span>
                  </td>
                  <td className="py-2 text-right text-ink-600">
                    {marge != null ? (
                      <span className={marge < 20 ? "text-amber-700" : ""}>{marge}%</span>
                    ) : (
                      <span className="text-ink-400">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <p className="text-xs text-ink-500">
          Laat beide velden leeg om een functie zonder norm te laten. Vul je er één in, vul dan ook de andere in:
          anders staat er op de helft van een dienst geen tarief.
        </p>

        <button
          type="submit"
          className="rounded-full bg-burgundy px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy-900"
        >
          Opslaan
        </button>
      </AnswerForm>
    </div>
  );
}
