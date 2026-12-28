"use server";

/**
 * Betalingen: kijken mag met `payroll.read`; alles wat geld laat vertrekken vraagt
 * `payroll.pay`. De regels staan in @/lib/domain/betaalbatch.
 */
import { redirect } from "next/navigation";

import { annuleerBetaalbatch, maakBetaalbatch, markeerBetaald } from "@/lib/domain/betaalbatch";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { requirePermission } from "@/lib/permissions";

const PAGINA = "/admin/business/betalingen";

export async function batchAanmaken(formData: FormData): Promise<void> {
  const session = await requirePermission("payroll", "pay");
  await assertImpersonationAllowed();
  const ids = formData.getAll("factuur").map(String).filter(Boolean);
  const datum = String(formData.get("uitvoerDatum") ?? "");
  const res = await maakBetaalbatch({
    chefInvoiceIds: ids,
    uitvoerDatum: datum,
    actorUserId: session.user.id,
    notitie: String(formData.get("notitie") ?? "") || undefined,
  });
  redirect(res.ok ? `${PAGINA}?ok=${res.nummer}` : `${PAGINA}?error=${encodeURIComponent(res.error)}`);
}

export async function betaaldMarkeren(formData: FormData): Promise<void> {
  const session = await requirePermission("payroll", "pay");
  await assertImpersonationAllowed();
  const res = await markeerBetaald(String(formData.get("batchId") ?? ""), session.user.id);
  redirect(res.ok ? `${PAGINA}?ok=${res.aantal}-betaald` : `${PAGINA}?error=${encodeURIComponent(res.error)}`);
}

export async function batchAnnuleren(formData: FormData): Promise<void> {
  const session = await requirePermission("payroll", "pay");
  await assertImpersonationAllowed();
  const res = await annuleerBetaalbatch(String(formData.get("batchId") ?? ""), session.user.id);
  redirect(res.ok ? `${PAGINA}?ok=geannuleerd` : `${PAGINA}?error=${encodeURIComponent(res.error)}`);
}
