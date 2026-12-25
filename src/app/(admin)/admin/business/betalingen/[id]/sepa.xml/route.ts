/**
 * POST /admin/business/betalingen/[id]/sepa.xml — the bank file for one batch, from the button on
 * the payments page. Only that button makes a file: opening the address does nothing.
 *
 * Generating it flips the batch to `generated`, never to `paid`: downloading a file is not
 * a payment, and a bank can still refuse the batch. Confirming execution is a separate,
 * human step on the betalingen page.
 *
 * The response is `no-store` and marked as an attachment. It contains every chef's IBAN in
 * the clear — that is unavoidable, a payment file is what it is — so it must not sit in a
 * proxy cache or render in a browser tab someone leaves open.
 */
import { NextResponse } from "next/server";

import { genereerSepa } from "@/lib/domain/betaalbatch";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { requirePermission } from "@/lib/permissions";

export const dynamic = "force-dynamic";

/** Back to the page with the button. Relative, so it stays on the address the person is on. */
const terug = (vraag = "") =>
  new NextResponse(null, { status: 303, headers: { location: `/admin/business/betalingen${vraag}` } });

export async function GET() {
  return terug();
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("payroll", "pay");
  await assertImpersonationAllowed();
  const { id } = await params;

  const res = await genereerSepa(id, session.user.id);
  if (!res.ok) return terug(`?error=${encodeURIComponent(res.error)}`);

  return new NextResponse(res.xml, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "content-disposition": `attachment; filename="${res.bestandsnaam}"`,
      "cache-control": "no-store, no-cache, must-revalidate",
    },
  });
}
