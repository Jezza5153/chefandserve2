/**
 * MoneyStrip — KPI-5. A compact 3-up money strip (Laatste 7 dagen / Laatste 30 dagen / Dit jaar)
 * showing omzet · uurtarief chefs · tariefmarge from the KPI snapshot, with what the figures
 * mean underneath. Pass `unapproved` to say how much worked time is not in them yet.
 * Read-only, server-safe.
 */
import type { MoneyWindow } from "@/lib/domain/platform-rollups";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import type { UnapprovedHours } from "@/lib/domain/reporting";
import { formatEuro } from "@/lib/hours-labels";

function MoneyCard({ title, w }: { title: string; w: MoneyWindow }) {
  return (
    <div className="rounded-lg border border-ink-200 bg-white p-5">
      <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{title}</p>
      <p className="mt-1 text-2xl font-semibold text-ink-900">{formatEuro(w.revenueCents)}</p>
      <p className="text-[11px] text-ink-500">omzet</p>
      <dl className="mt-3 space-y-1 text-xs text-ink-600">
        <div className="flex justify-between gap-2">
          <dt>Uurtarief chefs</dt>
          <dd className="tabular-nums">{formatEuro(w.loonCostCents)}</dd>
        </div>
        <div className="flex justify-between gap-2 font-medium text-ink-900">
          <dt>Tariefmarge</dt>
          <dd className="tabular-nums">{formatEuro(w.marginCents)}</dd>
        </div>
      </dl>
    </div>
  );
}

export function MoneyStrip({
  week,
  month,
  ytd,
  unapproved,
}: {
  week: MoneyWindow;
  month: MoneyWindow;
  ytd: MoneyWindow;
  unapproved?: UnapprovedHours;
}) {
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-3">
        <MoneyCard title="Laatste 7 dagen" w={week} />
        <MoneyCard title="Laatste 30 dagen" w={month} />
        <MoneyCard title="Dit jaar" w={ytd} />
      </div>
      {unapproved && unapproved.rows > 0 ? (
        <p className="mt-3 text-sm text-ink-700" title={DEFINITIONS.unapproved}>
          Nog niet in deze cijfers:{" "}
          <strong className="text-ink-900">
            {unapproved.hours} gewerkte uren ({formatEuro(unapproved.clientCents)})
          </strong>{" "}
          die nog niet zijn goedgekeurd. {waitsForText(unapproved.waitsFor)}
        </p>
      ) : null}
      <p className="mt-2 max-w-prose text-[11px] text-ink-500">
        Tot en met gisteren. {DEFINITIONS.revenue} {DEFINITIONS.rateMargin}
      </p>
    </div>
  );
}

function waitsForText(w: UnapprovedHours["waitsFor"]): string {
  const parts = [
    w.chef > 0 ? `${w.chef} bij de chef` : null,
    w.client > 0 ? `${w.client} bij de klant` : null,
    w.office > 0 ? `${w.office} bij kantoor` : null,
  ].filter(Boolean);
  return `Urenbriefjes die wachten: ${parts.join(", ")}.`;
}
