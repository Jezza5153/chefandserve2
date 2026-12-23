/**
 * GET /api/invoice/<id>/pdf: an invoice as a PDF.
 *
 * The office with `invoices.read` gets every invoice, also a draft. A client gets the invoices of its
 * own company that were sent, once CLIENT_INVOICE_DETAILS_ENABLED is on. For everybody else, and for
 * an invoice without a file, there is nothing here: 404, whatever the reason.
 */
import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { consentMissing } from "@/lib/consent";
import { db } from "@/lib/db/client";
import { clients, invoices } from "@/lib/db/schema";
import { logDownload } from "@/lib/download-log";
import { env } from "@/lib/env";
import { hasPermission } from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const nothing = () => new NextResponse("Not Found", { status: 404 });

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await auth();
  if (!session?.user?.id) return new NextResponse("Unauthorized", { status: 401 });
  if (await consentMissing(session.user)) return new NextResponse("Forbidden", { status: 403 });

  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return nothing();
  const allowed = session.user.kind === "client" ? await isOwn(id, session.user.id) : await hasPermission(session, "invoices", "read");
  if (!allowed) return nothing();

  const { invoicePdf } = await import("@/lib/domain/invoice-pdf"); // Heavy.
  const pdf = await invoicePdf(id);
  if (!pdf) return nothing();

  await logDownload({ userId: session.user.id, resource: "invoices", resourceId: id });
  return new NextResponse(Buffer.from(pdf.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${pdf.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

/** An invoice that this login may see in the portal. */
async function isOwn(invoiceId: string, userId: string): Promise<boolean> {
  if (env.CLIENT_INVOICE_DETAILS_ENABLED !== "true") return false;
  const [own] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .innerJoin(clients, eq(clients.id, invoices.clientId))
    .where(and(eq(invoices.id, invoiceId), eq(clients.userId, userId), inArray(invoices.status, ["sent", "paid", "credit"])));
  return Boolean(own);
}
