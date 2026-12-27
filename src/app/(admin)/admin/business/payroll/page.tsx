/**
 * /admin/business/payroll — payroll batch builder (PR-CHEF-7).
 *
 * V1: CSV-first. Owner can:
 *   - See which approved hours of a period go into a batch, and which don't and why
 *   - Tick what waits for a person: hours of a chef who works both ways, a correction that takes
 *     something off the wage, and approved expense claims
 *   - Create a new payroll_batch (status=draft) grouping those rows
 *   - Download the CSV
 *   - Mark batch as exported (flips shift_hours.status → 'exported'), or cancel a draft
 */

import { desc } from "drizzle-orm";
import Link from "next/link";
import { z } from "zod";

import { db } from "@/lib/db/client";
import { payrollBatches } from "@/lib/db/schema";
import { CATEGORIE_LABEL, claimSettledOutside, type OpenClaim } from "@/lib/domain/expense-claims";
import {
  getPayrollPreview,
  parsePayrollPeriod,
  type PayrollCorrection,
  type PayrollHours,
} from "@/lib/domain/payroll";
import { erZijnToeslagen } from "@/lib/domain/surcharges";
import { amsterdamDayKey, formatDutchDay, getDutchMonthRange, shiftMonthKey } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";

import { cancelBatchAction, createBatchAction, markExportedAction, settleClaimAction } from "./actions";

export const metadata = { title: "Payroll", robots: { index: false } };
export const dynamic = "force-dynamic";

const SAVED: Record<string, string> = {
  created: "✓ Batch klaargezet. Download de CSV en markeer als geëxporteerd zodra het in Payingit staat.",
  exported: "✓ Batch gemarkeerd als geëxporteerd. De uren kun je nog steeds aan de klant factureren.",
  cancelled:
    "✓ Batch geannuleerd. Wat erin zat is weer vrij voor een nieuwe batch. Gebruik het oude CSV-bestand niet meer.",
  "claim-back": "✓ De declaratie staat er weer bij. Vink hem aan als hij met een batch mee moet.",
};

const NOT_SAVED: Record<string, string> = {
  "no-rows": "Er is niets om klaar te zetten in die periode. Het zit al in een andere batch, of je hebt nog niets gekozen.",
  "missing-dates":
    "Deze periode kan niet: een datum ontbreekt of bestaat niet, of de laatste dag ligt voor de eerste. Hieronder staat vorige maand. Kies de datums opnieuw.",
  stale: "Batch is in de tussentijd al veranderd.",
  "hours-changed":
    "In deze batch zitten uren, een correctie of een declaratie die intussen zijn vervallen of teruggezet. Annuleer de batch, maak een nieuwe en gebruik het oude CSV-bestand niet.",
  "claim-not-open":
    "Er is niets veranderd: deze declaratie zit al in een batch, staat op een factuur van de chef of was al afgehandeld.",
};

/* -------- page -------- */

export default async function PayrollPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string; van?: string; tot?: string; chef?: string; claim?: string }>;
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

  const { included, toChoose, ownInvoice, corrections, claims } = await getPayrollPreview(
    parsePayrollPeriod(start, end)!,
  );
  const more = corrections.filter((c) => c.chefCents > 0);
  const less = corrections.filter((c) => c.chefCents < 0);
  const payrollClaims = claims.filter((c) => !c.ownInvoice);
  const settled = sp.ok === "claim-settled" && z.string().uuid().safeParse(sp.claim).success ? await claimSettledOutside(sp.claim!) : null;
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

  const belowZero = less.find((c) => c.chefId === sp.chef)?.chefName ?? "een chef";
  const flashOk = settled
    ? `✓ Declaratie van ${settled.chefName}, ${formatEuro(settled.chefCents)}: al betaald buiten het systeem. Die komt in geen batch meer.`
    : SAVED[sp.ok ?? ""];
  const flashErr =
    sp.error === "below-zero"
      ? `Er is geen batch gemaakt: voor ${belowZero} gaat er meer af dan erbij komt. Haal het vinkje bij die correctie weg, en vink hem aan in een batch waarin de chef genoeg uren heeft.`
      : (sp.van || sp.tot) && !asked
        ? NOT_SAVED["missing-dates"]
        : NOT_SAVED[sp.error ?? ""];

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
          Toeslagen zitten in de bedragen op deze pagina en in het bestand, voor de chef en voor de klant. Het
          bedrag achter ‘toeslag klant’ komt vanzelf op de factuur, je hoeft het daar niet bij te zetten. Meer
          daarover staat bij{" "}
          <Link href="/admin/business/toeslagen" className="text-burgundy underline underline-offset-2">
            Toeslagen
          </Link>
          .
        </p>
      ) : null}

      {flashOk ? (
        <p className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {flashOk}
          {settled && mayWrite ? (
            <button form={`undo-${settled.claimId}`} className="ml-2 underline">
              Zet terug
            </button>
          ) : null}
        </p>
      ) : null}
      {settled && mayWrite ? <SettleForm id={`undo-${settled.claimId}`} claimId={settled.claimId} start={start} end={end} undo /> : null}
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

          {more.length > 0 ? (
            <div>
              <p>
                Gaat ook mee: {more.length === 1 ? "een correctie" : `${more.length} correcties`} van uren die al
                in een batch zitten of op een factuur van de chef staan. Er komt{" "}
                {formatEuro(more.reduce((sum, c) => sum + c.chefCents, 0))} bij.
              </p>
              <ul className="mt-2 space-y-1">
                {more.map((c) => (
                  <li key={c.hoursId}>{describeCorrection(c)}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {less.length > 0 ? (
            <fieldset className="rounded border border-amber-300 bg-amber-50/60 p-3">
              <legend className="px-1 font-medium text-ink-900">Te veel betaald</legend>
              <p>
                Deze uren zitten al in een batch of staan op een factuur van de chef, en zijn daarna naar beneden
                gecorrigeerd. Is die batch nog een concept, annuleer hem dan en maak een nieuwe: dan klopt het
                bedrag meteen. Is er al uitbetaald, spreek het dan eerst af met de chef en vink aan wat er in deze
                batch af mag. Een chef komt in een batch nooit onder nul.
              </p>
              <ul className="mt-2 space-y-1">
                {less.map((c) => (
                  <li key={c.hoursId}>
                    <label className="flex items-baseline gap-2">
                      <input type="checkbox" name="correctionHoursId" value={c.hoursId} disabled={!mayWrite} />
                      <span>{describeCorrection(c)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          ) : null}

          {claims.length > 0 ? (
            <fieldset id="declaraties" className="rounded border border-amber-300 bg-amber-50/60 p-3">
              <legend className="px-1 font-medium text-ink-900">Goedgekeurde declaraties</legend>
              <p>
                Vink aan wat met deze batch mee moet. Heeft de chef het geld al op een andere manier gekregen,
                druk dan op ‘Al betaald buiten het systeem’. Dan komt de declaratie in geen batch meer.
              </p>
              <ul className="mt-2 space-y-2">
                {claims.map((c) => (
                  <li key={c.claimId} className="flex flex-wrap items-baseline justify-between gap-2">
                    {c.ownInvoice ? (
                      <span>{describeClaim(c)} · zzp-chef: gaat via zijn eigen factuur</span>
                    ) : (
                      <label className="flex items-baseline gap-2">
                        <input type="checkbox" name="claimId" value={c.claimId} disabled={!mayWrite} />
                        <span>{describeClaim(c)}</span>
                      </label>
                    )}
                    {mayWrite ? (
                      <button
                        form={`settle-${c.claimId}`}
                        className="rounded-full border border-ink-300 bg-white px-3 py-1 text-xs text-ink-700 hover:border-burgundy hover:text-burgundy"
                      >
                        Al betaald buiten het systeem
                      </button>
                    ) : null}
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

          {mayWrite && included.length + toChoose.length + corrections.length + payrollClaims.length > 0 ? (
            <button
              type="submit"
              className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
            >
              Maak batch {formatDate(start)} – {formatDate(end)}
            </button>
          ) : null}
        </form>
        {/* A form cannot stand inside another one: the buttons above point to these. */}
        {mayWrite
          ? claims.map((c) => (
              <SettleForm key={c.claimId} id={`settle-${c.claimId}`} claimId={c.claimId} start={start} end={end} />
            ))
          : null}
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
                    // A file, not a page: a <Link> would fetch it by itself, and every fetch is logged as a download.
                    <a
                      href={`/admin/business/payroll/${b.id}/export.csv`}
                      className="rounded-full border border-burgundy/40 bg-white px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5"
                    >
                      ⬇ CSV
                    </a>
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

function SettleForm({ id, claimId, start, end, undo }: { id: string; claimId: string; start: string; end: string; undo?: boolean }) {
  return (
    <form id={id} action={settleClaimAction} className="hidden">
      <input type="hidden" name="claimId" value={claimId} />
      <input type="hidden" name="van" value={start} />
      <input type="hidden" name="tot" value={end} />
      {undo ? <input type="hidden" name="undo" value="1" /> : null}
    </form>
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
    h.corrected ? "na goedkeuring gecorrigeerd" : null,
    h.typeUnknown ? "dienstverband niet ingevuld" : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

const describeCorrection = (c: PayrollCorrection) =>
  [
    c.chefName,
    `dienst van ${formatDate(c.shiftStart)}`,
    c.clientName,
    formatEuro(c.chefCents),
    c.onChefInvoice ? "uren staan op een factuur van de chef, die nu geen facturen meer stuurt" : null,
    c.reasons.join(" / "),
  ]
    .filter(Boolean)
    .join(" · ");

const describeClaim = (c: OpenClaim) =>
  [
    c.chefName,
    formatDate(c.claimedAt),
    CATEGORIE_LABEL[c.category] ?? c.category,
    formatEuro(c.chefCents),
    c.description,
    c.clientCents ? `${c.clientName} betaalt ${formatEuro(c.clientCents)} excl. btw` : null,
  ]
    .filter(Boolean)
    .join(" · ");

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
