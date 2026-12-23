/**
 * /admin/business/payroll — payroll batch builder (PR-CHEF-7).
 *
 * V1: CSV-first. Owner can:
 *   - See which approved hours of a period go into a batch, and which don't and why
 *   - Create a new payroll_batch (status=draft) grouping those rows
 *   - Download the CSV
 *   - Mark batch as exported (flips shift_hours.status → 'exported'), or cancel a draft
 */

import { desc } from "drizzle-orm";
import Link from "next/link";

import { db } from "@/lib/db/client";
import { payrollBatches } from "@/lib/db/schema";
import { getPayrollPreview, parsePayrollPeriod, type PayrollHours } from "@/lib/domain/payroll";
import { erZijnToeslagen } from "@/lib/domain/surcharges";
import { amsterdamDayKey, formatDutchDay, getDutchMonthRange, shiftMonthKey } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";

import { cancelBatchAction, createBatchAction, markExportedAction } from "./actions";

export const metadata = { title: "Payroll", robots: { index: false } };
export const dynamic = "force-dynamic";

/* -------- page -------- */

export default async function PayrollPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string; van?: string; tot?: string }>;
}) {
  const session = await requirePermission("payroll", "read");
  const mayWrite = await hasPermission(session, "payroll", "write");
  const mayDownload = await hasPermission(session, "payroll", "export");
  const sp = await searchParams;

  // Period default: last calendar month
  const lastMonth = getDutchMonthRange(shiftMonthKey(amsterdamDayKey(new Date()).slice(0, 7), -1));

  const asked = parsePayrollPeriod(sp.van ?? "", sp.tot ?? "");
  const start = asked ? sp.van! : lastMonth.startKey;
  const end = asked ? sp.tot! : lastMonth.endKey;

  const { included, toChoose, ownInvoice } = await getPayrollPreview(
    parsePayrollPeriod(start, end)!,
  );
  const everything = await getPayrollPreview();
  const outsidePeriod =
    everything.included.length + everything.toChoose.length - included.length - toChoose.length;

  // Existing batches
  const batches = await db
    .select()
    .from(payrollBatches)
    .orderBy(desc(payrollBatches.createdAt))
    .limit(50);
  const hasSurcharges = await erZijnToeslagen();

  const flashOk =
    sp.ok === "created"
      ? "✓ Batch klaargezet. Download de CSV en markeer als geëxporteerd zodra het in Payingit staat."
      : sp.ok === "exported"
        ? "✓ Batch gemarkeerd als geëxporteerd. De uren kun je nog steeds aan de klant factureren."
        : sp.ok === "cancelled"
          ? "✓ Batch geannuleerd. De uren zijn weer vrij voor een nieuwe batch. Gebruik het oude CSV-bestand niet meer."
          : null;
  const flashErr =
    sp.error === "no-rows"
      ? "Geen uren om klaar te zetten in die periode. Ze zitten al in een andere batch, of je hebt nog niets gekozen."
      : sp.error === "missing-dates" || ((sp.van || sp.tot) && !asked)
        ? "Deze periode kan niet: een datum ontbreekt of bestaat niet, of de laatste dag ligt voor de eerste. Hieronder staat vorige maand. Kies de datums opnieuw."
        : sp.error === "stale"
          ? "Batch is in de tussentijd al veranderd."
          : sp.error === "hours-changed"
            ? "In deze batch zitten uren die intussen zijn vervallen of teruggezet. Annuleer de batch, maak een nieuwe en gebruik het oude CSV-bestand niet."
            : null;

  return (
    <div className="mx-auto max-w-5xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Operations
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Payroll
      </h1>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700">
        Goedgekeurde uren klaarzetten voor de loonrun en als CSV-bestand downloaden.
      </p>
      {hasSurcharges ? (
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-ink-700">
          Toeslagen zitten in de bedragen op deze pagina en in het bestand, voor de chef en voor de klant. Op
          de factuur komt de toeslag nog niet vanzelf: zet het bedrag achter ‘toeslag klant’ zelf als losse
          regel op het concept. Meer daarover staat bij{" "}
          <Link href="/admin/business/toeslagen" className="text-burgundy underline underline-offset-2">
            Toeslagen
          </Link>
          .
        </p>
      ) : null}

      {flashOk ? (
        <p className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {flashOk}
        </p>
      ) : null}
      {flashErr ? (
        <p className="mt-4 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {flashErr}
        </p>
      ) : null}

      {/* Create batch form */}
      <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-serif text-xl text-ink-900">Nieuwe batch</h2>
        <form className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
              Periode van
            </span>
            <input
              type="date"
              name="van"
              required
              defaultValue={start}
              className="rounded border border-ink-200 bg-white px-3 py-2 font-mono text-sm text-ink-900 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
            />
          </label>
          <label className="block">
            <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
              Periode tot
            </span>
            <input
              type="date"
              name="tot"
              required
              defaultValue={end}
              className="rounded border border-ink-200 bg-white px-3 py-2 font-mono text-sm text-ink-900 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
            />
          </label>
          <button
            type="submit"
            className="rounded-full border border-burgundy/40 px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy hover:bg-burgundy/5"
          >
            Toon uren
          </button>
        </form>

        <form action={createBatchAction} className="mt-6 space-y-5 text-sm text-ink-700">
          <input type="hidden" name="periodStart" value={start} />
          <input type="hidden" name="periodEnd" value={end} />

          <details>
            <summary className="cursor-pointer">
              Gaat mee: <strong>{included.length}</strong>{" "}
              {included.length === 1 ? "dienst" : "diensten"}, {formatEuro(chefTotal(included))} voor
              de chefs{surchargeNote(included.reduce((sum, h) => sum + h.chefSurchargeCents, 0))}
            </summary>
            <ul className="mt-2 space-y-1">
              {included.map((h) => (
                <li key={h.hoursId}>{describe(h)}</li>
              ))}
            </ul>
          </details>

          {toChoose.length > 0 ? (
            <fieldset className="rounded border border-amber-300 bg-amber-50/60 p-3">
              <legend className="px-1 font-medium text-ink-900">Kies per dienst</legend>
              <p>
                Deze chefs werken soms via payroll en soms met een eigen factuur. Vink alleen aan wat
                via payroll gaat. De rest blijft hier staan.
              </p>
              <ul className="mt-2 space-y-1">
                {toChoose.map((h) => (
                  <li key={h.hoursId}>
                    <label className="flex items-baseline gap-2">
                      <input type="checkbox" name="hoursId" value={h.hoursId} disabled={!mayWrite} />
                      <span>{describe(h)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          ) : null}

          {ownInvoice.length > 0 ? (
            <div>
              <p>
                Gaat niet mee: <strong>{ownInvoice.length}</strong>{" "}
                {ownInvoice.length === 1 ? "dienst" : "diensten"} van zzp-chefs. Zij sturen zelf een
                factuur; die betaal je via Betalingen.
              </p>
              <ul className="mt-2 space-y-1">
                {ownInvoice.map((h) => (
                  <li key={h.hoursId}>{describe(h)}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {outsidePeriod > 0 ? (
            <p>
              Buiten deze periode {outsidePeriod === 1 ? "staat" : "staan"} nog{" "}
              <strong>{outsidePeriod}</strong> {outsidePeriod === 1 ? "dienst" : "diensten"} die in
              geen batch {outsidePeriod === 1 ? "zit" : "zitten"}.
            </p>
          ) : null}

          {mayWrite && included.length + toChoose.length > 0 ? (
            <button
              type="submit"
              className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
            >
              Maak batch {formatDate(start)} – {formatDate(end)}
            </button>
          ) : null}
        </form>
      </section>

      {/* Existing batches */}
      <section className="mt-10">
        <h2 className="font-serif text-xl text-ink-900">Eerdere batches</h2>
        {batches.length === 0 ? (
          <p className="mt-3 rounded-lg border border-ink-200 bg-white p-6 text-center text-sm text-ink-500">
            Nog geen batches aangemaakt.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {batches.map((b) => (
              <li
                key={b.id}
                className="flex items-start justify-between gap-3 rounded-lg border border-ink-200 bg-white p-4"
              >
                <div className="min-w-0">
                  <p className="font-serif text-base text-ink-900">
                    Batch · {formatPeriodDay(b.periodStart)} – {formatPeriodDay(b.periodEnd)}
                  </p>
                  <p className="mt-1 text-xs text-ink-500">
                    {b.rowCount ?? 0} regels · Chef {formatEuro(b.totalChefCostCents ?? 0)}{" "}
                    · Klant {formatEuro(b.totalClientRevenueCents ?? 0)} · Tariefmarge{" "}
                    {formatEuro(b.totalMarginCents ?? 0)}
                  </p>
                  {b.exportedAt ? (
                    <p className="mt-0.5 text-xs text-emerald-700">
                      ✓ Geëxporteerd op {formatDate(b.exportedAt)}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {mayDownload && b.status !== "void" ? (
                    <Link
                      href={`/admin/business/payroll/${b.id}/export.csv`}
                      className="rounded-full border border-burgundy/40 bg-white px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5"
                    >
                      ⬇ CSV
                    </Link>
                  ) : null}
                  <BatchStatusBadge status={b.status} />
                  {mayWrite && b.status === "draft" ? (
                    <form action={cancelBatchAction}>
                      <input type="hidden" name="batchId" value={b.id} />
                      <button
                        type="submit"
                        title="Alleen als het CSV-bestand nog niet naar payroll is"
                        className="rounded-full border border-ink-300 px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-ink-600 hover:border-burgundy hover:text-burgundy"
                      >
                        Annuleer batch
                      </button>
                    </form>
                  ) : null}
                  {mayWrite && b.status === "draft" ? (
                    <form action={markExportedAction}>
                      <input type="hidden" name="batchId" value={b.id} />
                      <button
                        type="submit"
                        className="rounded-full bg-emerald-600 px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-emerald-700"
                      >
                        Markeer geëxporteerd
                      </button>
                    </form>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function chefTotal(rows: PayrollHours[]): number {
  return rows.reduce((sum, h) => sum + h.chefCents, 0);
}

const surchargeNote = (cents: number) => (cents ? `, waarvan ${formatEuro(cents)} toeslag` : "");

function describe(h: PayrollHours): string {
  const parts = [
    h.chefName,
    formatDate(h.shiftStart),
    h.clientName,
    `${formatEuro(h.chefCents)}${surchargeNote(h.chefSurchargeCents)}`,
    h.clientSurchargeCents ? `toeslag klant ${formatEuro(h.clientSurchargeCents)}` : null,
    h.typeUnknown ? "dienstverband niet ingevuld" : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

const STATUS_LABEL: Record<string, string> = {
  draft: "concept",
  exported: "geëxporteerd",
  partially_failed: "deels mislukt",
  corrected: "gecorrigeerd",
  void: "geannuleerd",
};

function BatchStatusBadge({ status }: { status: string }) {
  const tone =
    status === "exported"
      ? "bg-emerald-100 text-emerald-700"
      : status === "draft"
        ? "bg-amber-100 text-amber-800"
        : status === "void"
          ? "bg-bg-gray text-ink-500"
          : "bg-burgundy/10 text-burgundy";
  return (
    <span
      className={`rounded-full px-2 py-0.5 font-ui text-[9px] font-medium uppercase tracking-wider ${tone}`}
    >
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function formatDate(d: Date | string): string {
  return formatDutchDay(d, { day: "numeric", month: "short", year: "numeric" });
}

/** A day of a batch period is held in UTC; the last day of an older batch as 23:59 of that day. */
const formatPeriodDay = (d: Date) => formatDate(d.toISOString().slice(0, 10));
