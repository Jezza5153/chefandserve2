/**
 * /admin/business/money-assumptions — CHEF-PR8. Owner-editable tax/wage table
 * behind the Money Explainer + the vakantiegeld estimate. Verifying + tuning these
 * against the current official tables (Belastingdienst loontabellen, Rijksoverheid
 * minimumloon/vakantiegeld) IN-APP is the prerequisite for flipping
 * MONEY_EXPLAINER_ENABLED. settings:write only. Values live in business_settings
 * (key 'money_assumptions'), merged over the code defaults by getMoneyAssumptions().
 */
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { fieldClass, Input } from "@/components/forms/Fields";
import {
  getMoneyAssumptions,
  invalidateSettingCache,
  setMoneyAssumptions,
  SETTING_KEYS,
  type MoneyForm,
} from "@/lib/business-settings";
import { formatDutchDay } from "@/lib/dutch-time";
import { eur } from "@/lib/money";
import { requirePermission } from "@/lib/permissions";
import { shownAnswer, type Answer } from "@/lib/portal-answers";
import { alsoChanged, refusedBecause } from "@/lib/settings-form";
import { typedFields } from "@/lib/typed-fields";

import { AnswerNote } from "../AnswerNote";

export const metadata = { title: "Geld-aannames" };
export const dynamic = "force-dynamic";

const FIELDS = [
  { key: "vacationPct", label: "Vakantiegeld" },
  { key: "payrollEffectiveTaxPct", label: "Payroll: effectieve loonheffing (indicatie)" },
  { key: "noKortingExtraPct", label: "Extra inhouding zonder loonheffingskorting" },
  { key: "zzpIncomeTaxReservePct", label: "ZZP: reservering inkomstenbelasting" },
  { key: "zzpZvwPct", label: "ZZP: Zvw-bijdrage" },
  { key: "vatPct", label: "BTW" },
  { key: "employerChargesPct", label: "Werkgeverslasten bovenop cheftarief (indicatie)" },
] as const;

const PAGE = "/admin/business/money-assumptions";
const ANSWERS = { 1: { tone: "done", text: "Opgeslagen." } } as const satisfies Record<string, Answer>;

/** Every field of the form, with what the screen calls it. */
const LABELS = new Map<string, string>([...FIELDS.map(({ key, label }) => [key, label] as const), ["source", "Bron / toelichting"]]);
/** A percentage as it stands in its field. */
const inField = (pct: unknown) => String(pct).replace(".", ",");

export default async function MoneyAssumptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; ook?: string }>;
}) {
  await requirePermission("settings", "write");
  const sp = await searchParams;
  // Another server may have saved something since this one last looked.
  invalidateSettingCache(SETTING_KEYS.moneyAssumptions);
  const a = await getMoneyAssumptions();
  const opened = Object.fromEntries([...LABELS.keys()].map((key) => [key, a[key as keyof MoneyForm]])) as MoneyForm;
  // Changed by somebody else in the meantime: the address names the fields, the values are those of now.
  const others = String(sp.ook ?? "").split(",").flatMap((key) => {
    if (!LABELS.has(key)) return [];
    return [key === "source" ? LABELS.get(key)! : `${LABELS.get(key)} (nu ${inField(a[key as keyof MoneyForm])}%)`];
  });
  const answer = shownAnswer(ANSWERS, { ok: sp.ok });

  async function save(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("settings", "write");
    const typed = typedFields(formData);
    const values: MoneyForm = { ...opened, source: typed.text("source") };
    for (const { key, label } of FIELDS) {
      // As it stood there. An older one can have more decimals than somebody may type now.
      if (typed.text(key) === inField(opened[key])) continue;
      const bps = typed.percent(key, label);
      if (!typed.text(key)) typed.refuse(label, "vul een percentage in, bijvoorbeeld 12,5.");
      else if (bps !== null && bps > 10_000) typed.refuse(label, "een percentage boven 100 kan hier niet.");
      else if (bps !== null) values[key] = bps / 100;
    }
    if (values.source.length > 500) typed.refuse(LABELS.get("source")!, "dit is te lang. Het mag hooguit 500 tekens zijn.");
    const problem = typed.problem();
    if (problem) return problem;

    const res = await setMoneyAssumptions(values, session.user.id, opened);
    if (!res.ok) {
      return refusedBecause(
        res.clash.map(({ field, was, now }) =>
          field === "source" ? LABELS.get(field)! : `${LABELS.get(field)} (was ${inField(was)}%, nu ${inField(now)}%)`,
        ),
      );
    }
    const changed = res.meanwhile.map(({ field }) => field).join(",");
    redirect(`${PAGE}?ok=1${changed ? `&ook=${changed}` : ""}`);
  }

  return (
    <div className="mx-auto max-w-2xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Instellingen</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Geld-aannames</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">
        Deze waarden voeden de <strong>Geld uitgelegd</strong>-rekenhulp + de
        vakantiegeld-schatting van chefs. Het zijn <strong>indicaties</strong>, geen
        loonstrook of belastingadvies. Controleer ze tegen de actuele officiële tabellen
        voordat de rekenhulp voor chefs aan gaat.
      </p>

      <AnswerNote
        answer={answer && others.length > 0 ? { ...answer, tone: "attention" } : answer}
        more={[
          `Laatst gecontroleerd: ${formatDutchDay(a.lastUpdated, { day: "numeric", month: "long", year: "numeric" })}.`,
          ...(others.length > 0 ? [alsoChanged(others)] : []),
        ].join(" ")}
      />

      {/* Fresh after every save: a field that still held an older value would put it back the next time. */}
      <AnswerForm
        key={JSON.stringify(opened)}
        action={save}
        className="mt-6 space-y-4 rounded-lg border border-ink-200 bg-white p-6"
      >
        <p className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-800">
          <span>Minimumloon per uur (21+), volgens de wet. Past zichzelf aan.</span>
          <span>{eur(Math.round(a.minimumWageHour * 100))}</span>
        </p>
        {FIELDS.map((f) => (
          <label key={f.key} className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-ink-800">{f.label}</span>
            <span className="flex items-center gap-1">
              <span className="w-28">
                <Input
                  name={f.key}
                  defaultValue={inField(a[f.key])}
                  inputMode="decimal"
                  autoComplete="off"
                  className="text-right"
                />
              </span>
              <span className="w-4 text-sm text-ink-500">%</span>
            </span>
          </label>
        ))}
        <label className="block">
          <span className="text-sm text-ink-800">Bron / toelichting</span>
          <textarea
            name="source"
            rows={2}
            defaultValue={a.source}
            className={`mt-1 ${fieldClass}`}
          />
        </label>
        <p className="text-xs text-ink-400">Opslaan stempelt de datum "laatst gecontroleerd" op vandaag.</p>
        <button className="rounded-full bg-burgundy px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy-900">
          Opslaan
        </button>
      </AnswerForm>
    </div>
  );
}
