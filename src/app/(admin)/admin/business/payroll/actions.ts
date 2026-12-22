"use server";

/**
 * Payroll server actions. Looking at batches is `payroll.read`; making, cancelling and
 * closing one is `payroll.write`. The rules live in @/lib/domain/payroll.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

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
    actorUserId: session.user.id,
  });
  revalidatePath(PAGE);
  redirect(`${PAGE}?van=${start}&tot=${end}&${res.ok ? "ok=created" : `error=${res.reason}`}`);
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
