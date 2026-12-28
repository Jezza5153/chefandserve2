"use server";

/**
 * Decisions on a ZZP chef's invoice. Approving or rejecting is `payroll.write`, marking it
 * paid is `payroll.pay`. The rules live in @/lib/domain/chef-invoices.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { SeenWork } from "@/lib/domain/chef-invoice-check";
import { decideChefInvoice, type ApprovalRefusal } from "@/lib/domain/chef-invoices";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { euroError, parseEuroCents } from "@/lib/euro";
import { requirePermission } from "@/lib/permissions";

const PAGE = "/admin/business/chef-invoices";

const NOT_APPROVED: Record<ApprovalRefusal, string> = {
  "wrong-state": "Er is niets veranderd: over deze factuur is al beslist. Ververs de pagina.",
  "bad-vat": "Btw: dit kan niet kloppen bij het bedrag van de factuur. Kijk op de factuur hoeveel btw erop staat.",
  "work-changed":
    "Niet goedgekeurd: het openstaande werk is intussen veranderd. Ververs de pagina en kijk de vinkjes opnieuw na.",
  "reason-needed":
    "Niet goedgekeurd: de factuur is hoger dan het aangevinkte werk. Vink aan wat er nog bij hoort, of schrijf op waarom het meer mag zijn.",
};

/** "hours:<id>=22400": what was ticked, and the amount that stood beside it. */
function seenWork(ticked: FormDataEntryValue): SeenWork {
  const [key = "", cents] = String(ticked).split("=");
  return { key, chefCents: Number(cents) };
}

/** Approve from the page of one invoice. Returns why nothing was saved, and the form keeps what was typed. */
export async function approveAction(_previous: string | null, formData: FormData): Promise<string | null> {
  const session = await requirePermission("payroll", "write");
  await assertImpersonationAllowed();
  const vat = parseEuroCents(formData.get("vatEur"));
  if (vat.error) return `Btw: ${euroError(vat.error)}`;
  if (vat.cents === null) return "Btw: vul in hoeveel btw er op de factuur staat. Staat er geen btw op, vul dan 0 in.";

  const res = await decideChefInvoice({
    id: String(formData.get("id") ?? ""),
    decidedBy: session.user.id,
    decision: "approved",
    vatCents: vat.cents,
    items: formData.getAll("work").map(seenWork),
    reason: String(formData.get("approvalReason") ?? ""),
  });
  if (!res.ok) return res.reason === "in-payment-batch" ? NOT_APPROVED["wrong-state"] : NOT_APPROVED[res.reason];
  revalidatePath(PAGE, "layout");
  redirect(`${PAGE}?ok=approved`);
}

export async function decideAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const session =
    decision === "paid"
      ? await requirePermission("payroll", "pay")
      : await requirePermission("payroll", "write");
  await assertImpersonationAllowed();
  if (!id || (decision !== "rejected" && decision !== "paid")) return;

  const who = { id, decidedBy: session.user.id };
  const res = await decideChefInvoice(
    decision === "paid" ? { ...who, decision } : { ...who, decision, decisionNote: String(formData.get("decisionNote") ?? "") },
  );
  revalidatePath(PAGE, "layout");
  redirect(res.ok ? `${PAGE}?ok=${decision}` : `${PAGE}?error=${res.reason}`);
}
