/**
 * /admin/business/tarieven — the rate card: what a role should cost and earn per hour.
 *
 * Until this existed, nothing in the system knew what a sous-chef ought to cost. Both
 * rates were typed by hand on every shift with no prefill and nothing to check against,
 * so €34 where €43 was meant came straight off the margin and surfaced nowhere.
 *
 * A norm, not a rule. `createShift` only uses these to fill a rate that was left blank,
 * and a deviation is remarked on, never blocked — klanten have their own deals and the
 * operator stays the one who decides. settings:write only; values live in
 * `business_settings` under key 'rate_card'.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { MoneyInput } from "@/components/forms/Fields";
import { recordAuditFromRequest } from "@/lib/audit";
import { getTariefkaart, leesTariefkaart, normMarge, setTariefkaart, type Vakniveau } from "@/lib/domain/rate-card";
import { formatChefRole } from "@/lib/labels";
import { requirePermission } from "@/lib/permissions";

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

async function opslaan(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("settings", "write");
  const { kaart, error } = leesTariefkaart(formData, ROLLEN, formatChefRole);
  if (error !== null) return error;
  await setTariefkaart(kaart, session.user.id);
  await recordAuditFromRequest({
    userId: session.user.id,
    action: "business_settings.rate_card_updated",
    resource: "business_settings",
    resourceId: "rate_card",
    after: { rollen: Object.keys(kaart).length },
  }).catch(() => {});
  revalidatePath("/admin/business/tarieven");
  redirect("/admin/business/tarieven?ok=1");
}

export default async function TarievenPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string }>;
}) {
  await requirePermission("settings", "write");
  const sp = await searchParams;
  const kaart = await getTariefkaart();
  const ingevuld = Object.keys(kaart).length;

  return (
    <div className="mx-auto max-w-3xl">
      <header>
        <h1 className="font-serif text-2xl text-ink-900">Tarieven per functie</h1>
        <p className="mt-1 text-sm text-ink-600">
          Wat een functie <strong>hoort</strong> te kosten en te verdienen, per uur. Bij het aanmaken van een dienst
          worden deze bedragen ingevuld als je zelf niets invult — en als je een ander tarief kiest, zegt het systeem
          er iets van maar houdt je nooit tegen.
        </p>
        <p className="mt-1 text-sm text-ink-500">
          Dit zijn de kale uurtarieven. Toeslagen voor nacht, weekend of spoed komen hier bovenop en horen niet in
          deze bedragen verwerkt te worden.
        </p>
      </header>

      {sp.ok ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50/60 px-4 py-2.5 text-sm text-emerald-900">
          Opgeslagen. {ingevuld} {ingevuld === 1 ? "functie heeft" : "functies hebben"} nu een norm.
        </p>
      ) : null}

      {ingevuld === 0 ? (
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50/60 px-4 py-2.5 text-sm text-amber-900">
          Er staat nog geen enkel standaardtarief. Zolang dat zo is wordt er niets voorgevuld en kan een typefout in
          een tarief nergens opvallen.
        </p>
      ) : null}

      <AnswerForm action={opslaan} className="mt-6 space-y-4">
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
