import type { ReactNode } from "react";

import type { InvoiceFact, InvoiceView } from "@/lib/invoice-view";

/**
 * An invoice on a screen, for the office and for the client. Draws what `invoiceView` says, like the
 * PDF and the mail; `moreFacts`, `beside` and `children` are for what is not on the invoice itself.
 */
export function InvoicePaper({
  view,
  moreFacts = [],
  beside,
  children,
}: {
  view: InvoiceView;
  moreFacts?: InvoiceFact[];
  /** Next to the amount of a line. */
  beside?: (lineId: string) => ReactNode;
  /** Under the lines, above the totals. */
  children?: ReactNode;
}) {
  return (
    <>
      <section className="mt-6 grid gap-6 rounded-lg border border-ink-200 bg-white p-5 sm:grid-cols-2 sm:p-6">
        <div className="sm:col-span-2">
          <Label>Gegevens</Label>
          <Facts facts={[...view.facts, ...moreFacts]} />
        </div>
        {view.seller ? <Party label="Van" party={view.seller} /> : null}
        <Party label="Aan" party={view.billTo} />
      </section>

      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5 sm:p-6">
        <Label>Regels</Label>
        {view.lines.length === 0 ? (
          <p className="mt-3 text-sm text-ink-500">Geen regels op deze factuur.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink-200/60">
            {view.lines.map((line) => (
              <li key={line.id} className="flex items-start justify-between gap-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="break-words text-ink-900">{line.what}</p>
                  {line.detail ? <p className="mt-0.5 text-xs text-ink-500">{line.detail}</p> : null}
                  {line.vat ? <p className="mt-0.5 text-xs text-ink-500">{line.vat}</p> : null}
                </div>
                <div className="flex shrink-0 items-start gap-3">
                  <span className="tabular-nums text-ink-900">{line.amount}</span>
                  {beside?.(line.id)}
                </div>
              </li>
            ))}
          </ul>
        )}
        {children}
        <dl className="mt-4 space-y-1.5 border-t border-ink-200 pt-4 text-sm">
          {view.totals.map((row) => (
            <Row key={row.label} fact={row} />
          ))}
          <div className="flex justify-between gap-4 border-t border-ink-200 pt-2 font-semibold text-ink-900">
            <dt>{view.total.label}</dt>
            <dd className="tabular-nums">{view.total.value}</dd>
          </div>
        </dl>
      </section>

      {view.payment.length > 0 || view.note ? (
        <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5 sm:p-6">
          <Label>{view.payment.length > 0 ? "Betalen" : "Verrekenen"}</Label>
          {view.payment.length > 0 ? <Facts facts={view.payment} /> : null}
          {view.note ? <p className="mt-2 text-sm text-ink-700">{view.note}</p> : null}
        </section>
      ) : null}
    </>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <h2 className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">{children}</h2>;
}

function Facts({ facts }: { facts: InvoiceFact[] }) {
  return (
    <dl className="mt-2 space-y-1 text-sm">
      {facts.map((fact) => (
        <Row key={fact.label} fact={fact} />
      ))}
    </dl>
  );
}

function Row({ fact }: { fact: InvoiceFact }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-500">{fact.label}</dt>
      <dd className="min-w-0 break-words text-right tabular-nums text-ink-900">{fact.value}</dd>
    </div>
  );
}

function Party({ label, party }: { label: string; party: { name: string; lines: string[] } }) {
  return (
    <div>
      <Label>{label}</Label>
      <div className="mt-2 space-y-0.5 text-sm text-ink-700">
        <p className="font-medium text-ink-900">{party.name}</p>
        {party.lines.map((line) => (
          <p key={line} className="whitespace-pre-line">{line}</p>
        ))}
      </div>
    </div>
  );
}
