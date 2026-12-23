/**
 * /admin/business/hours — admin bulk-approval queue (PR-CHEF-3).
 *
 * Eligible rows (client_signed + close to the planning + no notes + rates set)
 * show a per-row [Goedkeur] button + a checkbox for bulk-select.
 * Ineligible rows route to the detail page for manual review.
 *
 * Each approval is a separate atomic transaction (NOT one giant tx —
 * preserves idempotency).
 *
 * Looking needs hours.read, approving needs hours.approve.
 */

import { asc, desc, eq, inArray } from "drizzle-orm";
import Link from "next/link";
import { revalidatePath } from "next/cache";

import { ApproveHoursForm } from "./ApproveHoursForm";
import { HumanStatusBadge } from "@/components/hours/HumanStatusBadge";
import { db } from "@/lib/db/client";
import { chefs, clients, shiftHours, shifts } from "@/lib/db/schema";
import {
  approveHoursBulk,
  deviations,
  hoursRemark,
  type BulkApproval,
} from "@/lib/domain/hours";
import { currentHoursOf } from "@/lib/domain/hours-corrections";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatEuro, formatWorkedMinutes } from "@/lib/hours-labels";
import { hasPermission, requirePermission } from "@/lib/permissions";

export const metadata = { title: "Uren keuren", robots: { index: false } };
export const dynamic = "force-dynamic";
/** Every approval sends its mails before the next one starts, so a full list takes minutes. */
export const maxDuration = 300;

const FILTER_OPTIONS: Array<{
  key: string;
  label: string;
  statuses: Array<typeof shiftHours.$inferSelect.status>;
}> = [
  { key: "wacht_op_mij", label: "Wacht op mij", statuses: ["client_signed"] },
  { key: "wacht_op_klant", label: "Wacht op klant", statuses: ["submitted"] },
  { key: "wacht_op_chef", label: "Wacht op chef", statuses: ["draft", "client_rejected", "admin_rejected"] },
  { key: "afgerond", label: "Afgerond", statuses: ["admin_approved", "exported"] },
];

/* -------- server action: approve the ticked rows, or one ------------- */

async function bulkApprove(_previous: BulkApproval | null, formData: FormData) {
  "use server";
  const session = await requirePermission("hours", "approve");

  // A row's own button sends `only`; the ticked boxes are not meant then.
  const only = formData.get("only");
  const ids = only ? [only] : formData.getAll("hoursId");
  const result = await approveHoursBulk({
    hoursIds: ids.map(String),
    approverUserId: session.user.id,
  });

  revalidatePath("/admin/business/hours");
  return result;
}

/* -------- page ------------------------------------------------------- */

export default async function AdminHoursQueuePage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string; ok?: string }>;
}) {
  const session = await requirePermission("hours", "read");
  const canApprove = await hasPermission(session, "hours", "approve");
  const sp = await searchParams;
  const filterKey = sp.filter ?? "wacht_op_mij";
  const active = FILTER_OPTIONS.find((f) => f.key === filterKey) ?? FILTER_OPTIONS[0];

  const rows = await db
    .select({
      h: shiftHours,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
      shiftRole: shifts.roleNeeded,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(inArray(shiftHours.status, active.statuses))
    .orderBy(filterKey === "afgerond" ? desc(shifts.startsAt) : asc(shifts.startsAt))
    .limit(200);

  const current = await currentHoursOf(rows.map((r) => r.h.id));
  const enriched = rows.map((r) => {
    const anomalyNote = explainAnomaly({ ...r.h, shiftStart: r.shiftStart, shiftEnd: r.shiftEnd });
    return {
      ...r,
      now: current.get(r.h.id)!,
      anomalyNote,
      eligible: canApprove && r.h.status === "client_signed" && !anomalyNote,
    };
  });

  const eligibleCount = enriched.filter((e) => e.eligible).length;

  // What the detail page did before it sent the user back here.
  const flashOk =
    sp.ok === "approved"
      ? "✓ Uren goedgekeurd."
      : sp.ok === "rejected"
        ? "✓ Uren teruggezet. De chef en de klant krijgen bericht."
        : sp.ok === "voided"
          ? "✓ Uren vervallen. Ze worden niet uitbetaald of gefactureerd."
          : null;

  return (
    <div className="mx-auto max-w-6xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Operations
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Uren keuren
      </h1>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700">
        {canApprove
          ? "Uren met een aankruisvakje hebben geen afwijkingen. Die kun je hier goedkeuren, per stuk of meerdere tegelijk. Bij de andere staat wat je eerst moet bekijken."
          : "Je kunt de uren hier bekijken. Goedkeuren kan alleen iemand met dat recht."}
      </p>

      {flashOk ? (
        <p className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {flashOk}
        </p>
      ) : null}

      {/* Filters */}
      <div className="mt-6 flex flex-wrap gap-2">
        {FILTER_OPTIONS.map((f) => (
          <Link
            key={f.key}
            href={`/admin/business/hours?filter=${f.key}`}
            className={`rounded-full px-4 py-1.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] transition-colors ${
              filterKey === f.key
                ? "bg-burgundy text-white"
                : "border border-ink-200 bg-white text-ink-700 hover:border-burgundy/40"
            }`}
          >
            {f.label}
          </Link>
        ))}
      </div>

      <ApproveHoursForm key={active.key} action={bulkApprove} eligibleCount={eligibleCount}>
        {rows.length === 0 ? (
          <p className="mt-4 rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-500">
            {filterKey === "wacht_op_mij"
              ? "Geen uren om te keuren — alles bijgewerkt."
              : filterKey === "wacht_op_klant"
                ? "Geen uren wachten op een klant."
                : filterKey === "wacht_op_chef"
                  ? "Alle chefs zijn bij."
                  : "Geen afgeronde uren."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-ink-200 bg-white">
            <table className="w-full min-w-[900px]">
              <thead className="bg-bg-gray text-left">
                <tr>
                  <th className="px-3 py-3 w-8" />
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Chef
                  </th>
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Klant
                  </th>
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Datum
                  </th>
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Uren
                  </th>
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Bedrag chef
                  </th>
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Tariefmarge
                  </th>
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Status
                  </th>
                  <th className="px-3 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
                    Actie
                  </th>
                </tr>
              </thead>
              <tbody>
                {enriched.map(({ h, now, chefName, clientName, shiftStart, eligible, anomalyNote }, i) => {
                  return (
                    <tr
                      key={h.id}
                      className={i < enriched.length - 1 ? "border-b border-ink-200" : ""}
                    >
                      <td className="px-3 py-2 align-top">
                        {eligible ? (
                          <input
                            type="checkbox"
                            name="hoursId"
                            value={h.id}
                            className="h-4 w-4 accent-emerald-600"
                            aria-label="Selecteer voor bulk goedkeuren"
                          />
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-sm text-ink-900">{chefName}</td>
                      <td className="px-3 py-2 text-sm text-ink-700">{clientName}</td>
                      <td className="px-3 py-2 text-xs text-ink-500">
                        {formatDutchDay(shiftStart, { day: "numeric", month: "short" })}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {formatWorkedMinutes(now.workedMinutes)}
                        {now.lastCorrectionId ? <div className="mt-1 text-[11px] text-ink-500">gecorrigeerd</div> : null}
                        {anomalyNote ? (
                          <div className="mt-1 text-[11px] text-burgundy">⚠ {anomalyNote}</div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{formatEuro(now.chefCents)}</td>
                      <td className="px-3 py-2 font-mono text-xs">{formatEuro(now.clientCents - now.chefCents)}</td>
                      <td className="px-3 py-2">
                        <HumanStatusBadge status={h.status} />
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {eligible ? (
                          <button
                            type="submit"
                            name="only"
                            value={h.id}
                            className="mr-3 rounded-full bg-emerald-600 px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-emerald-700 disabled:bg-ink-300"
                          >
                            ✓ Goedkeur
                          </button>
                        ) : null}
                        {/* The detail page asks for the right to approve. */}
                        {canApprove ? (
                          <Link
                            href={`/admin/business/hours/${h.id}`}
                            className="font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy hover:underline"
                          >
                            Open →
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </ApproveHoursForm>

      <p className="mt-8 text-xs text-ink-500">
        Zonder afwijking betekent: de klant heeft getekend, begin en einde liggen
        elk hooguit 30 minuten naast de planning, de pauze is hooguit een uur, er
        staat geen opmerking bij en beide tarieven zijn ingevuld. In de bedragen
        van goedgekeurde uren zitten de toeslagen en correcties. Bij uren die nog
        niet zijn goedgekeurd komt een toeslag er pas bij het goedkeuren bij.
      </p>
    </div>
  );
}

/* -------- bits ------------------------------------------------------- */

function explainAnomaly(row: Parameters<typeof hoursRemark>[0]): string | null {
  switch (hoursRemark(row)) {
    case "no_rate":
      return "Tarief ontbreekt";
    case "deviates":
      return deviations(row).join(", ");
    case "chef_note":
      return "Chef-opmerking";
    case "client_note":
      return "Klant-opmerking";
    case null:
      return null;
  }
}
