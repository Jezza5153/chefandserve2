/**
 * /admin/business/money-assumptions — CHEF-PR8. Owner-editable tax/wage table
 * behind the Money Explainer + the vakantiegeld estimate. Verifying + tuning these
 * against the current official tables (Belastingdienst loontabellen, Rijksoverheid
 * minimumloon/vakantiegeld) IN-APP is the prerequisite for flipping
 * MONEY_EXPLAINER_ENABLED. settings:write only. Values live in business_settings
 * (key 'money_assumptions'), merged over the code defaults by getMoneyAssumptions().
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { fieldClass, Input } from "@/components/forms/Fields";
import { getMoneyAssumptions, setMoneyAssumptions } from "@/lib/business-settings";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { eur } from "@/lib/money";
import { recordAuditFromRequest } from "@/lib/audit";
import { requirePermission } from "@/lib/permissions";
import { typedFields } from "@/lib/typed-fields";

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

async function save(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("settings", "write");
  const typed = typedFields(formData);
  const patch: Record<string, number | string> = {};
  for (const { key, label } of FIELDS) {
    const bps = typed.percent(key, label);
    if (!typed.text(key)) typed.refuse(label, "vul een percentage in, bijvoorbeeld 12,5.");
    else if (bps !== null && bps > 10_000) typed.refuse(label, "een percentage boven 100 kan hier niet.");
    else if (bps !== null) patch[key] = bps / 100;
  }
  const problem = typed.problem();
  if (problem) return problem;
  const source = String(formData.get("source") ?? "").trim();
  if (source) patch.source = source.slice(0, 500);
  // Stamp "last verified" to today on every save.
  patch.lastUpdated = amsterdamDayKey(new Date());

  await setMoneyAssumptions(patch, session.user.id);
  await recordAuditFromRequest({
    userId: session.user.id,
    action: "business_settings.money_assumptions_updated",
    resource: "business_settings",
    resourceId: "money_assumptions",
    after: patch,
  }).catch(() => {});
  revalidatePath("/admin/business/money-assumptions");
  redirect("/admin/business/money-assumptions?ok=1");
}

export default async function MoneyAssumptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string }>;
}) {
  await requirePermission("settings", "write");
  const sp = await searchParams;
  const a = await getMoneyAssumptions();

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

      {sp.ok ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          ✓ Opgeslagen — bijgewerkt op {a.lastUpdated}.
        </p>
      ) : null}

      <AnswerForm action={save} className="mt-6 space-y-4 rounded-lg border border-ink-200 bg-white p-6">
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
                  defaultValue={String(a[f.key]).replace(".", ",")}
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
