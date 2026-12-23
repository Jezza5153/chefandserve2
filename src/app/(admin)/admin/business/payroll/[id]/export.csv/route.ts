/**
 * GET /admin/business/payroll/[id]/export.csv — PR-CHEF-7.
 *
 * Streams the CSV for a payroll_batch. Admin only.
 *
 * CSV columns:
 *   batch_id, line_id, shift_hours_id, chef_external_id, chef_name,
 *   client_external_id, client_name, shift_date, started_at, ended_at,
 *   break_minutes, worked_minutes, chef_rate_cents, chef_amount_cents,
 *   client_rate_cents, client_amount_cents, regel_soort, omschrijving,
 *   chef_toeslag_cents, client_toeslag_cents, toeslagen
 *
 * The payroll party reads the columns by position: a new one goes at the end. The toeslag columns
 * say how much of chef_amount_cents and client_amount_cents is a surcharge.
 *
 * External IDs come from external_refs (provider='payingit'). If a chef
 * doesn't have one yet, column is empty — payroll team can fill it in
 * downstream then admin can re-map via PR-CHEF-FUT api_clients.
 */

import { and, asc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  externalRefs,
  payrollBatchLines,
  payrollBatches,
  shiftHours,
  shifts, chefExpenseClaims } from "@/lib/db/schema";
import { csvDownload, type CsvValue } from "@/lib/csv";
import { getToeslagenVoorUren, type BewaardeToeslag } from "@/lib/domain/surcharges";
import { logDownload } from "@/lib/download-log";
import { amsterdamDayKey, dutchInputValue } from "@/lib/dutch-time";
import { computeChefAmountCents } from "@/lib/hours-labels";
import { requirePermission } from "@/lib/permissions";
import { percentTekst } from "@/lib/surcharges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "2026-07-10 17:00", Dutch time. */
const moment = (d: Date | undefined) => (d ? dutchInputValue(d).replace("T", " ") : "");

/** How much of the amount on a line is a surcharge. A line that was made without them stays 0. */
function surchargeIn(lineCents: number, workedMinutes: number, rateCents: number, storedCents: number): number {
  return lineCents === computeChefAmountCents(workedMinutes, rateCents) + storedCents ? storedCents : 0;
}

/** "Nachttoeslag, 113 min, chef 50%, klant 50%", for the person who checks the wage. */
const surchargeText = (t: BewaardeToeslag) =>
  `${t.label}, ${t.minuten} min, chef ${percentTekst(t.chefPctBps)}, klant ${percentTekst(t.clientPctBps)}`;

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requirePermission("payroll", "export");
  const { id } = await ctx.params;

  const [batch] = await db
    .select()
    .from(payrollBatches)
    .where(eq(payrollBatches.id, id))
    .limit(1);
  if (!batch) return new NextResponse("Not found", { status: 404 });
  // Its hours may already be in another file.
  if (batch.status === "void") {
    return new NextResponse("Deze batch is geannuleerd. Gebruik de nieuwe batch.", { status: 409 });
  }

  const rows = await db
    .select({
      lineId: payrollBatchLines.id,
      shiftHoursId: payrollBatchLines.shiftHoursId,
      amount: payrollBatchLines.amountCents,
      clientAmount: payrollBatchLines.clientAmountCents,
      h: shiftHours,
      claimId: payrollBatchLines.expenseClaimId,
      claimCategory: chefExpenseClaims.category,
      claimDescription: chefExpenseClaims.description,
      claimChefId: chefExpenseClaims.chefId,
      claimCreatedAt: chefExpenseClaims.createdAt,
      chefId: chefs.id,
      chefName: chefs.fullName,
      clientId: clients.id,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
    })
    .from(payrollBatchLines)
    // leftJoin, not innerJoin: a payroll line is no longer always an hours line. An
    // approved expense claim is money owed to the chef and has no shift_hours row, so an
    // inner join would drop it from the file silently — the chef would simply not be paid.
    .leftJoin(shiftHours, eq(shiftHours.id, payrollBatchLines.shiftHoursId))
    .leftJoin(chefExpenseClaims, eq(chefExpenseClaims.id, payrollBatchLines.expenseClaimId))
    .leftJoin(chefs, eq(chefs.id, sql`coalesce(${shiftHours.chefId}, ${chefExpenseClaims.chefId})`))
    .leftJoin(clients, eq(clients.id, sql`coalesce(${shiftHours.clientId}, ${chefExpenseClaims.clientId})`))
    .leftJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(payrollBatchLines.batchId, id))
    .orderBy(asc(shifts.startsAt), asc(chefs.fullName), asc(payrollBatchLines.id));
  const surchargesOf = await getToeslagenVoorUren(rows.flatMap((r) => r.shiftHoursId ?? []));

  // Resolve external refs once per chef + client
  const chefIds = [...new Set(rows.map((r) => r.chefId).filter((x): x is string => !!x))];
  const clientIds = [...new Set(rows.map((r) => r.clientId).filter((x): x is string => !!x))];
  const chefRefs = new Map<string, string>();
  const clientRefs = new Map<string, string>();
  if (chefIds.length > 0) {
    const refs = await db
      .select()
      .from(externalRefs)
      .where(
        and(eq(externalRefs.provider, "payingit"), eq(externalRefs.entityType, "chef")),
      );
    for (const r of refs) {
      if (chefIds.includes(r.entityId)) chefRefs.set(r.entityId, r.externalId);
    }
  }
  if (clientIds.length > 0) {
    const refs = await db
      .select()
      .from(externalRefs)
      .where(
        and(
          eq(externalRefs.provider, "payingit"),
          eq(externalRefs.entityType, "client"),
        ),
      );
    for (const r of refs) {
      if (clientIds.includes(r.entityId)) clientRefs.set(r.entityId, r.externalId);
    }
  }

  const header = [
    "batch_id",
    "line_id",
    "shift_hours_id",
    "chef_external_id",
    "chef_name",
    "client_external_id",
    "client_name",
    "shift_date",
    "started_at",
    "ended_at",
    "break_minutes",
    "worked_minutes",
    "chef_rate_cents",
    "chef_amount_cents",
    "client_rate_cents",
    "client_amount_cents",
    // Nieuw: onderscheidt een urenregel van een doorbelaste declaratie. Zonder deze
    // kolom zou Payingit twee wezenlijk verschillende regels als hetzelfde lezen.
    "regel_soort",
    "omschrijving",
    "chef_toeslag_cents",
    "client_toeslag_cents",
    "toeslagen",
  ];
  const surchargeCells = ({ h, amount, clientAmount }: (typeof rows)[number]): CsvValue[] => {
    if (!h) return ["", "", ""];
    const stored = surchargesOf.get(h.id) ?? [];
    const chef = stored.reduce((sum, t) => sum + t.chefAmountCents, 0);
    const client = stored.reduce((sum, t) => sum + t.clientAmountCents, 0);
    const inLine = [
      surchargeIn(amount, h.workedMinutes, h.chefRateCents, chef),
      surchargeIn(clientAmount, h.workedMinutes, h.clientRateCents, client),
    ];
    return [...inLine, inLine.some(Boolean) ? stored.map(surchargeText).join(" / ") : ""];
  };
  const lines = rows.map((r): CsvValue[] => [
    batch.id,
    r.lineId,
    r.shiftHoursId ?? "",
    (r.chefId ? chefRefs.get(r.chefId) : "") ?? "",
    r.chefName ?? "",
    (r.clientId ? clientRefs.get(r.clientId) : "") ?? "",
    r.clientName ?? "",
    // Een declaratie heeft geen dienst; dan is de indiendatum de enige datum die klopt.
    amsterdamDayKey(r.shiftStart ?? r.claimCreatedAt ?? new Date()),
    moment(r.h?.startedAt),
    moment(r.h?.endedAt),
    r.h?.breakMinutes ?? "",
    r.h?.workedMinutes ?? "",
    r.h?.chefRateCents ?? "",
    r.amount,
    r.h?.clientRateCents ?? "",
    r.clientAmount,
    r.claimId ? "declaratie" : "uren",
    r.claimId ? `${r.claimCategory ?? "declaratie"}${r.claimDescription ? ` — ${r.claimDescription}` : ""}` : "",
    ...surchargeCells(r),
  ]);

  const stop = await logDownload({
    userId: session.user.id,
    resource: "payroll_batches",
    resourceId: batch.id,
    details: { rows: lines.length },
    required: true,
  });
  return stop ?? csvDownload(`payroll-batch-${batch.id.slice(0, 8)}.csv`, header, lines);
}
