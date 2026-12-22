"use server";

/**
 * Decisions on a ZZP chef's invoice. Approving or rejecting is `payroll.write`, marking it
 * paid is `payroll.pay`. The rules live in @/lib/domain/chef-invoices.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { decideChefInvoice } from "@/lib/domain/chef-invoices";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { requirePermission } from "@/lib/permissions";

const PAGE = "/admin/business/chef-invoices";

export async function decideAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const session =
    decision === "paid"
      ? await requirePermission("payroll", "pay")
      : await requirePermission("payroll", "write");
  await assertImpersonationAllowed();
  if (!id || (decision !== "approved" && decision !== "rejected" && decision !== "paid")) return;

  const decisionNote =
    decision === "rejected" ? String(formData.get("decisionNote") ?? "").trim() || null : null;
  const res = await decideChefInvoice({ id, decidedBy: session.user.id, decision, decisionNote });
  revalidatePath(PAGE);
  redirect(res.ok ? PAGE : `${PAGE}?error=${res.reason}`);
}
