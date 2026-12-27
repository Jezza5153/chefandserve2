"use client";

import { useActionState, useEffect, useRef, useState } from "react";

import type { BulkApproval } from "@/lib/domain/hours";

type Props = {
  /** Gets every ticked `hoursId`, or only `only` when one row's own button was pressed. */
  action: (previous: BulkApproval | null, formData: FormData) => Promise<BulkApproval | null>;
  /** Rows that may be approved without opening them. */
  eligibleCount: number;
  children: React.ReactNode;
};

/**
 * The one form around the approval queue: the bar on top, the table with its
 * checkboxes and row buttons as children, and what came of the last press.
 *
 * The count reads the checkboxes themselves. React empties the form after an
 * action, so a list kept in state would then disagree with the screen.
 */
export function ApproveHoursForm({ action, eligibleCount, children }: Props) {
  const [result, submit, busy] = useActionState(action, null);
  const form = useRef<HTMLFormElement>(null);
  const [selected, setSelected] = useState(0);

  const boxes = () =>
    Array.from(form.current?.querySelectorAll<HTMLInputElement>('input[name="hoursId"]') ?? []);
  const count = () => setSelected(boxes().filter((b) => b.checked).length);
  // After every draw, on purpose. The same count again changes nothing, so it stops by itself.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setSelected(form.current?.querySelectorAll('input[name="hoursId"]:checked').length ?? 0);
  });

  function toggleAll() {
    const all = boxes();
    const tick = !all.every((b) => b.checked);
    for (const box of all) box.checked = tick;
    count();
  }

  return (
    <form ref={form} action={submit} onChange={count} className="mt-6">
      {result ? <ApprovalResult result={result} /> : null}
      <fieldset disabled={busy} className="min-w-0">
        {eligibleCount > 0 ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-300 bg-emerald-50 p-4">
            <div className="text-sm text-emerald-700">
              <strong className="text-emerald-800">{eligibleCount}</strong>{" "}
              {eligibleCount === 1 ? "uurbriefje" : "uurbriefjes"} zonder afwijking
              {selected > 0 ? (
                <span className="ml-2">
                  · <strong>{selected}</strong> geselecteerd
                </span>
              ) : null}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={toggleAll}
                className="rounded-full border border-emerald-600 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-emerald-700 hover:bg-emerald-100"
              >
                Selecteer alle
              </button>
              <button
                type="submit"
                className="rounded-full bg-emerald-600 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-ink-300"
              >
                {busy ? "Bezig met goedkeuren…" : "Keur selectie goed"}
              </button>
            </div>
          </div>
        ) : null}
        {children}
      </fieldset>
    </form>
  );
}

export function ApprovalResult({ result: { approved, skipped } }: { result: BulkApproval }) {
  return (
    <div role="status" className="mb-3 space-y-2">
      {approved > 0 ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          ✓ {approved} {approved === 1 ? "uurbriefje" : "uurbriefjes"} goedgekeurd.
        </p>
      ) : null}
      {skipped.length > 0 ? (
        <div className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          <p>
            {skipped.length} {skipped.length === 1 ? "uurbriefje" : "uurbriefjes"} overgeslagen:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {skipped.map((s) => (
              <li key={s.hoursId}>
                {s.what}: {s.why}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {approved + skipped.length === 0 ? (
        <p className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          Er is niets goedgekeurd. Vink eerst een of meer uurbriefjes aan.
        </p>
      ) : null}
    </div>
  );
}
