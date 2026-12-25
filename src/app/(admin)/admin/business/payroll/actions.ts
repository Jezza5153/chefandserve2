"use server";

/**
 * Payroll server actions. Looking at batches is `payroll.read`; making, cancelling and
 * closing one is `payroll.write`. The rules live in @/lib/domain/payroll.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { settleClaimOutside } from "@/lib/domain/expense-claims";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import {
  cancelPayrollBatch,
  createPayrollBatch,
  exportPayrollBatch,
  parsePayrollPeriod,
} from "@/lib/domain/payroll";
import { requirePermission } from "@/lib/permissions";

const PAGE = "/admin/business/payroll";

export async function createBatchAction(formData: FormData): Promise<void> {
  const session = await requirePermission("payroll", "write");
  await assertImpersonationAllowed();
  const start = String(formData.get("periodStart") ?? "");
  const end = String(formData.get("periodEnd") ?? "");
  const period = parsePayrollPeriod(start, end);
  if (!period) redirect(`${PAGE}?error=missing-dates`);

  const res = await createPayrollBatch({
    period,
    chosenHoursIds: formData.getAll("hoursId").map(String),
    chosenCorrectionHoursIds: formData.getAll("correctionHoursId").map(String),
    chosenClaimIds: formData.getAll("claimId").map(String),
    actorUserId: session.user.id,
  });
  revalidatePath(PAGE);
  const outcome = res.ok
    ? "ok=created"
    : `error=${res.reason}${res.reason === "below-zero" ? `&chef=${encodeURIComponent(res.chefId)}` : ""}`;
  redirect(`${PAGE}?van=${start}&tot=${end}&${outcome}`);
}

/** The chef got the money of a claim in another way; with `undo` that was a mistake. */
export async function settleClaimAction(formData: FormData): Promise<void> {
  const session = await requirePermission("payroll", "write");
  await assertImpersonationAllowed();
  const claimId = String(formData.get("claimId") ?? "");
  if (!z.string().uuid().safeParse(claimId).success) redirect(PAGE);

  const undo = formData.has("undo");
  const res = await settleClaimOutside({ claimId, actorUserId: session.user.id, undo });
  revalidatePath(PAGE);
  const period = new URLSearchParams();
  for (const key of ["van", "tot"]) if (formData.get(key)) period.set(key, String(formData.get(key)));
  const outcome = !res.ok ? "error=claim-not-open" : undo ? "ok=claim-back" : `ok=claim-settled&claim=${claimId}`;
  redirect(`${PAGE}?${period}&${outcome}#declaraties`);
}

export async function markExportedAction(formData: FormData): Promise<void> {
  const session = await requirePermission("payroll", "write");
  await assertImpersonationAllowed();
  const batchId = String(formData.get("batchId") ?? "");
  if (!batchId) redirect(PAGE);

  const res = await exportPayrollBatch({ batchId, actorUserId: session.user.id });
  revalidatePath(PAGE);
  redirect(`${PAGE}?${res.ok ? "ok=exported" : `error=${res.reason}`}`);
}

export async function cancelBatchAction(formData: FormData): Promise<void> {
  const session = await requirePermission("payroll", "write");
  await assertImpersonationAllowed();
  const batchId = String(formData.get("batchId") ?? "");
  if (!batchId) redirect(PAGE);

  const res = await cancelPayrollBatch({ batchId, actorUserId: session.user.id });
  revalidatePath(PAGE);
  redirect(`${PAGE}?${res.ok ? "ok=cancelled" : `error=${res.reason}`}`);
}
