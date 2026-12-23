import { SubmitOnce } from "@/app/(admin)/admin/business/shifts/[id]/_components/SubmitOnce";
import { fieldClass } from "@/components/forms/Fields";

/**
 * What stands between a chef and a shift, in the words of `checkPlacement`, and what the planner can
 * do about it. The same panel on every screen where the office plans, so the form is in the page and
 * works without scripts.
 */
export function OverrideDeployabilityBlock({
  step,
  blockers,
  final = false,
  heading = `${step} kan ${final ? "niet" : "alleen met reden"}`,
  action,
  hidden = {},
  reasonField = "overrideReason",
  placeholder,
}: {
  /** What the planner wants to do: "Voorstellen", "Bevestigen". */
  step: string;
  blockers: string[];
  /** No reason gets past it: there is no form. */
  final?: boolean;
  heading?: string;
  /** Left out for somebody who may look but not plan. */
  action?: (formData: FormData) => Promise<void> | void;
  hidden?: Record<string, string | number>;
  reasonField?: "overrideReason" | "marginOverrideReason";
  placeholder?: string;
}) {
  return (
    <div className="rounded-lg border border-red-300 bg-red-50/50 p-3 text-sm text-red-700">
      <p className="font-medium">{heading}</p>
      <ul className="mt-1 list-disc pl-5">
        {blockers.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
      <p className="mt-1 text-xs">
        {final
          ? "Een reden helpt hier niet. Kies een andere chef of andere tijden voor de dienst."
          : "Los het op, kies een andere chef, of geef een reden waarom het toch moet."}
      </p>
      {action && !final && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs font-medium underline underline-offset-2">
            Toch {step.toLowerCase()}, met een reden
          </summary>
          <form action={action} className="mt-2 flex flex-wrap items-end gap-2">
            {Object.entries(hidden).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={String(value)} />
            ))}
            <label className="block min-w-[200px] flex-1">
              <span className="mb-1 block text-xs">Reden (komt in het logboek)</span>
              <input name={reasonField} required minLength={10} placeholder={placeholder} className={fieldClass} />
            </label>
            <SubmitOnce className="rounded-full bg-red-700 px-3.5 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-white hover:bg-red-800">
              Toch {step.toLowerCase()}
            </SubmitOnce>
          </form>
        </details>
      )}
    </div>
  );
}

/** What the office should know about this chef on this shift. It stops nothing. */
export function LetOp({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return <p className="mt-2 text-xs text-amber-800">Let op: {warnings.join("; ")}</p>;
}
