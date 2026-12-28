"use client";

import { useState } from "react";

import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { btnClass, fieldClass, MoneyInput } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { checkInvoice, vatProblem, vatShare } from "@/lib/domain/chef-invoice-sums";
import { parseEuroCents } from "@/lib/euro";
import { formatEuro } from "@/lib/hours-labels";

export type WorkRow = { key: string; title: string; detail: string; chefCents: number; ticked: boolean };

/**
 * Tick the work an invoice pays and type its VAT. Counts along with what is typed; the server counts
 * again. Without `action` the page is for somebody who may only look: no fields, no button.
 */
export function ApproveForm({
  invoiceId,
  amountCents,
  work,
  action,
}: {
  invoiceId: string;
  amountCents: number;
  work: WorkRow[];
  action: AnswerAction | null;
}) {
  const [ticked, setTicked] = useState(() => new Set(work.filter((w) => w.ticked).map((w) => w.key)));
  const [vatText, setVatText] = useState("");
  const vatCents = parseEuroCents(vatText).cents;
  const expectedCents = work.reduce((sum, w) => sum + (ticked.has(w.key) ? w.chefCents : 0), 0);

  const list =
    work.length === 0 ? (
      <p className="text-sm text-ink-500">Er staat voor deze chef geen goedgekeurd werk meer open.</p>
    ) : (
      <ul className="divide-y divide-ink-100">
        {work.map((w) => (
          <li key={w.key}>
            <label className="flex items-start gap-3 py-2.5 text-sm">
              {action ? (
                <input
                  type="checkbox"
                  name="work"
                  value={`${w.key}=${w.chefCents}`}
                  checked={ticked.has(w.key)}
                  onChange={(e) => {
                    const next = new Set(ticked);
                    if (e.target.checked) next.add(w.key);
                    else next.delete(w.key);
                    setTicked(next);
                  }}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block text-ink-900">{w.title}</span>
                <span className="block break-words text-xs text-ink-500">{w.detail}</span>
              </span>
              <span className="shrink-0 tabular-nums text-ink-900">{formatEuro(w.chefCents)}</span>
            </label>
          </li>
        ))}
      </ul>
    );
  if (!action) return list;

  return (
    <AnswerForm action={action} className="space-y-5">
      <input type="hidden" name="id" value={invoiceId} />
      {list}
      <label className="block border-t border-ink-200 pt-4">
        <span className="mb-1 block text-sm text-ink-900">Btw op de factuur, in euro</span>
        <MoneyInput name="vatEur" required value={vatText} onChange={(e) => setVatText(e.target.value)} placeholder="50,40" />
        <span className="mt-1 block text-xs text-ink-500">Neem over wat er op de factuur staat. Staat er geen btw op, vul dan 0 in.</span>
      </label>
      <Sums amountCents={amountCents} vatCents={vatCents} expectedCents={expectedCents} />
      <label className="block">
        <span className="mb-1 block text-sm text-ink-900">Waarom mag het meer zijn?</span>
        <textarea name="approvalReason" rows={2} maxLength={500} className={fieldClass} />
        <span className="mt-1 block text-xs text-ink-500">
          Alleen nodig als de factuur hoger is dan het aangevinkte werk. Dit is voor kantoor, de chef leest het niet.
        </span>
      </label>
      <SubmitButton className={btnClass}>Goedkeuren</SubmitButton>
    </AnswerForm>
  );
}

/** The invoice without VAT, what was expected, and the difference. `decided`: only the amounts, no advice. */
export function Sums({
  amountCents,
  vatCents,
  expectedCents,
  decided = false,
}: {
  amountCents: number;
  /** Null: nobody typed it yet. */
  vatCents: number | null;
  expectedCents: number;
  decided?: boolean;
}) {
  const problem = vatCents === null ? null : vatProblem(amountCents, vatCents);
  const check = vatCents === null || problem ? null : checkInvoice({ amountCents, vatCents, expectedCents });
  return (
    <div className="space-y-2" aria-live="polite">
      <dl className="space-y-1 text-sm">
        <Row
          label={`Factuur zonder btw${check && vatCents ? ` (btw is ${vatShare(amountCents, vatCents)})` : ""}`}
          value={check ? formatEuro(check.netCents) : "vul eerst de btw in"}
        />
        <Row label="Verwacht voor het aangevinkte werk" value={formatEuro(expectedCents)} />
        {check ? (
          <Row
            label="Verschil"
            value={`${check.differenceCents > 0 ? "+" : ""}${formatEuro(check.differenceCents)}`}
            strong
          />
        ) : null}
      </dl>
      {problem ? <p className="text-sm text-burgundy">{problem}</p> : null}
      {check?.needsReason && !decided ? (
        <p className="text-sm text-burgundy">
          De chef vraagt {formatEuro(check.differenceCents)} meer dan het aangevinkte werk. Goedkeuren kan alleen met een
          reden.
        </p>
      ) : null}
      {check && check.differenceCents < 0 && !decided ? (
        <p className="text-sm text-ink-700">
          De chef vraagt {formatEuro(-check.differenceCents)} minder dan het aangevinkte werk. Wat is aangevinkt, telt
          daarna als betaald. Haal het vinkje weg bij werk dat niet op deze factuur staat.
        </p>
      ) : null}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "font-semibold text-ink-900" : ""}`}>
      <dt className={strong ? "" : "text-ink-500"}>{label}</dt>
      <dd className="text-right tabular-nums text-ink-900">{value}</dd>
    </div>
  );
}
